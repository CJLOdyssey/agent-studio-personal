// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ApiError, apiRequestText, setAccessToken } from './auth_store'

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  setAccessToken(null)
})

describe('apiRequestText', () => {
  it('returns markdown text and parses the attachment filename with auth headers', async () => {
    setAccessToken('access-token')
    const fetchMock = vi.fn().mockResolvedValue(
      new Response('# 文档解析失败说明', {
        status: 200,
        headers: {
          'Content-Type': 'text/markdown; charset=utf-8',
          'Content-Disposition': 'attachment; filename="document-error-doc-1.md"',
        },
      }),
    )
    vi.stubGlobal('fetch', fetchMock)

    const result = await apiRequestText('/v1/documents/doc-1/error-report')
    expect(result).toEqual({
      text: '# 文档解析失败说明',
      filename: 'document-error-doc-1.md',
    })
    const [path, init] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(path).toBe('/v1/documents/doc-1/error-report')
    expect((init.headers as Headers).get('Authorization')).toBe('Bearer access-token')
  })

  it('surfaces JSON API errors instead of returning error text as a report', async () => {
    setAccessToken('access-token')
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            error: {
              code: 'CONFLICT',
              message: '文档未处于失败状态，无需下载错误说明',
              request_id: 'req-1',
            },
          }),
          { status: 409, headers: { 'Content-Type': 'application/json' } },
        ),
      ),
    )

    await expect(apiRequestText('/v1/documents/doc-1/error-report')).rejects.toMatchObject({
      name: 'ApiError',
      status: 409,
      code: 'CONFLICT',
      requestId: 'req-1',
    })
    await expect(apiRequestText('/v1/documents/doc-1/error-report')).rejects.toBeInstanceOf(
      ApiError,
    )
  })
})
