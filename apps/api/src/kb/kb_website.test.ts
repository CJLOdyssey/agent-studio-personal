import { describe, expect, it, vi } from 'vitest'
import {
  OutboundRequestError,
  type DnsLookupFn,
  type SafeHttpResponse,
} from '@agentstudio/platform'
import {
  WebsiteFetchError,
  extractWebsiteContent,
  fetchWebsitePage,
  htmlToText,
  normalizeWebsiteUrl,
  normalizeWebsiteKeyLoose,
  websiteDocumentName,
} from './kb_website.js'

const publicDns: DnsLookupFn = async () => [{ address: '93.184.216.34', family: 4 }]
const privateDns: DnsLookupFn = async () => [{ address: '10.0.0.8', family: 4 }]

function htmlResponse(body: string, init: Partial<SafeHttpResponse> = {}): SafeHttpResponse {
  return {
    status: 200,
    headers: { 'content-type': 'text/html; charset=utf-8' },
    body: Buffer.from(body, 'utf8'),
    ...init,
  }
}

describe('website url normalization', () => {
  it('主机小写、去 hash 与尾斜杠，保留查询串', () => {
    expect(normalizeWebsiteUrl(' https://Docs.Example.com/guide/#top ')).toBe(
      'https://docs.example.com/guide',
    )
    expect(normalizeWebsiteUrl('https://docs.example.com/?page=2')).toBe(
      'https://docs.example.com/?page=2',
    )
    expect(normalizeWebsiteKeyLoose('/not-a-url')).toBe('/not-a-url')
  })

  it('非法地址抛 INVALID_URL', () => {
    expect(() => normalizeWebsiteUrl('not-a-url')).toThrowError(WebsiteFetchError)
    expect(() => normalizeWebsiteUrl('ftp://example.com')).toThrowError(/https/)
  })

  it('文档名取站点主机（去 www）', () => {
    expect(websiteDocumentName('https://www.example.com/a')).toBe('example.com - 网站同步')
  })
})

describe('html extraction', () => {
  it('去掉脚本样式并解码实体，块级标签换行', () => {
    const html =
      '<html><head><title> 产品 &amp; 文档 </title><style>.a{}</style></head>' +
      '<body><script>alert(1)</script><h1>标题</h1><p>第一&nbsp;段 &lt;ok&gt;</p><div>第二段</div></body></html>'
    const { title, text } = extractWebsiteContent(html)
    expect(title).toBe('产品 & 文档')
    expect(text).toBe('标题\n第一 段 <ok>\n第二段')
  })

  it('支持 #id / .class / tag 选择器并取首个匹配元素', () => {
    const html = '<body><nav>导航</nav><main id="content"><p>正文一</p><p>正文二</p></main></body>'
    expect(extractWebsiteContent(html, '#content').text).toBe('正文一\n正文二')
    expect(extractWebsiteContent(html, '.missing').text).toBe('')
    const nested = '<div class="box"><div>内层</div><span>外层</span></div>'
    expect(htmlToText(nested)).toContain('内层')
    expect(extractWebsiteContent(nested, 'div.box').text).toBe('内层\n外层')
    expect(extractWebsiteContent(html, 'nav').text).toBe('导航')
  })
})

describe('fetchWebsitePage 复用既有 SSRF 防护', () => {
  it('http 地址被 validateOutboundUrl 拦截，不发起请求', async () => {
    const request = vi.fn()
    await expect(
      fetchWebsitePage('http://example.com/a', { dnsLookup: publicDns, request }),
    ).rejects.toMatchObject({ code: 'OUTBOUND_BLOCKED', retryable: false })
    expect(request).not.toHaveBeenCalled()
  })

  it('解析到内网地址时被拦截，不发起请求', async () => {
    const request = vi.fn()
    await expect(
      fetchWebsitePage('https://intranet.example.com/', { dnsLookup: privateDns, request }),
    ).rejects.toMatchObject({ code: 'OUTBOUND_BLOCKED', retryable: false })
    expect(request).not.toHaveBeenCalled()
  })

  it('IP 字面量地址被拦截', async () => {
    const request = vi.fn()
    await expect(
      fetchWebsitePage('https://93.184.216.34/', { dnsLookup: publicDns, request }),
    ).rejects.toMatchObject({ code: 'OUTBOUND_BLOCKED' })
    expect(request).not.toHaveBeenCalled()
  })

  it('合法 HTTPS 页面经安全层请求并返回正文与内容哈希', async () => {
    const request = vi.fn(async () =>
      htmlResponse('<html><head><title>指南</title></head><body><p>你好 网站</p></body></html>'),
    )
    const result = await fetchWebsitePage('https://docs.example.com/guide#frag', {
      dnsLookup: publicDns,
      request,
    })
    expect(result.normalizedUrl).toBe('https://docs.example.com/guide')
    expect(result.title).toBe('指南')
    expect(result.text).toBe('你好 网站')
    expect(result.contentHash).toMatch(/^[0-9a-f]{64}$/)
    expect(request).toHaveBeenCalledTimes(1)
    const [url, options] = request.mock.calls[0] as unknown as [string, Record<string, unknown>]
    expect(url).toBe('https://docs.example.com/guide')
    expect(options['method']).toBe('GET')
    expect(options['allowQuery']).toBe(true)
    expect(options['timeoutMs']).toBe(8_000)
    expect(options['maxBytes']).toBe(2 * 1024 * 1024)
  })

  it('HTTP 错误、类型不支持、空正文与网络异常映射为站点级错误码', async () => {
    await expect(
      fetchWebsitePage('https://docs.example.com/', {
        dnsLookup: publicDns,
        request: async () => htmlResponse('err', { status: 503 }),
      }),
    ).rejects.toMatchObject({ code: 'HTTP_ERROR', retryable: true })

    await expect(
      fetchWebsitePage('https://docs.example.com/', {
        dnsLookup: publicDns,
        request: async () => htmlResponse('err', { status: 404 }),
      }),
    ).rejects.toMatchObject({ code: 'HTTP_ERROR', retryable: false })

    await expect(
      fetchWebsitePage('https://docs.example.com/file.pdf', {
        dnsLookup: publicDns,
        request: async () =>
          htmlResponse('%PDF', { headers: { 'content-type': 'application/pdf' } }),
      }),
    ).rejects.toMatchObject({ code: 'UNSUPPORTED_CONTENT', retryable: false })

    await expect(
      fetchWebsitePage('https://docs.example.com/', {
        dnsLookup: publicDns,
        request: async () => htmlResponse('<body><script>x</script></body>'),
      }),
    ).rejects.toMatchObject({ code: 'EMPTY_CONTENT', retryable: true })

    await expect(
      fetchWebsitePage('https://docs.example.com/', {
        selector: '#missing',
        dnsLookup: publicDns,
        request: async () => htmlResponse('<body><main>正文</main></body>'),
      }),
    ).rejects.toMatchObject({ code: 'EMPTY_CONTENT' })

    await expect(
      fetchWebsitePage('https://docs.example.com/', {
        dnsLookup: publicDns,
        request: async () => {
          throw new OutboundRequestError('TIMEOUT', 'timeout')
        },
      }),
    ).rejects.toMatchObject({ code: 'FETCH_TIMEOUT', retryable: true })
  })
})
