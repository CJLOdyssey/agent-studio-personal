import { describe, expect, it } from 'vitest'
import type { FastifyRequest } from 'fastify'
import {
  assertCookieRequestTrusted,
  assertSameOrigin,
  csrfTokensMatch,
  isUnsafeFormContentType,
} from './csrf.js'

function fakeRequest(input: {
  headers?: Record<string, string>
  protocol?: string
}): FastifyRequest {
  return {
    protocol: input.protocol ?? 'https',
    headers: input.headers ?? {},
  } as unknown as FastifyRequest
}

describe('CSRF and same-origin helpers', () => {
  it('classifies unsafe form content types', () => {
    expect(isUnsafeFormContentType('application/x-www-form-urlencoded')).toBe(true)
    expect(isUnsafeFormContentType('multipart/form-data; boundary=x')).toBe(true)
    expect(isUnsafeFormContentType('text/plain; charset=utf-8')).toBe(true)
    expect(isUnsafeFormContentType('application/json')).toBe(false)
    expect(isUnsafeFormContentType(undefined)).toBe(false)
  })

  it('compares csrf tokens safely', () => {
    expect(csrfTokensMatch('abc', 'abc')).toBe(true)
    expect(csrfTokensMatch('abc', 'abd')).toBe(false)
    expect(csrfTokensMatch('abc', 'abcd')).toBe(false)
    expect(csrfTokensMatch(undefined, 'abc')).toBe(false)
    expect(csrfTokensMatch('abc', undefined)).toBe(false)
  })

  it('requires same-origin when Origin or Referer is present but allows CLI requests', () => {
    expect(() => assertSameOrigin(fakeRequest({ headers: { host: 'app.test' } }))).not.toThrow()
    expect(() =>
      assertSameOrigin(fakeRequest({ headers: { host: 'app.test', origin: 'https://app.test' } })),
    ).not.toThrow()
    expect(() =>
      assertSameOrigin(
        fakeRequest({ headers: { host: 'app.test', referer: 'https://app.test/settings' } }),
      ),
    ).not.toThrow()
    expect(() =>
      assertSameOrigin(fakeRequest({ headers: { host: 'app.test', origin: 'https://evil.test' } })),
    ).toThrow(/请求来源不被允许/)
  })

  it('enforces double-submit csrf when a refresh cookie is present', () => {
    const noCookie = fakeRequest({
      headers: { host: 'app.test', origin: 'https://app.test', 'content-type': 'application/json' },
    })
    expect(() => assertCookieRequestTrusted(noCookie)).not.toThrow()

    const missingHeader = fakeRequest({
      headers: { host: 'app.test', cookie: 'refresh_token=refresh; csrf_token=csrf' },
    })
    expect(() => assertCookieRequestTrusted(missingHeader)).toThrow(/CSRF 校验失败/)

    const valid = fakeRequest({
      headers: {
        host: 'app.test',
        cookie: 'refresh_token=refresh; csrf_token=csrf',
        'x-csrf-token': 'csrf',
        origin: 'https://app.test',
        'content-type': 'application/json',
      },
    })
    expect(() => assertCookieRequestTrusted(valid)).not.toThrow()

    const form = fakeRequest({
      headers: {
        host: 'app.test',
        cookie: 'refresh_token=refresh; csrf_token=csrf',
        'x-csrf-token': 'csrf',
        'content-type': 'application/x-www-form-urlencoded',
      },
    })
    expect(() => assertCookieRequestTrusted(form)).toThrow(/不支持的请求类型/)
  })
})
