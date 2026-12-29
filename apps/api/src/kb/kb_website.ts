import { createHash } from 'node:crypto'
import {
  OutboundRequestError,
  OutboundUrlError,
  safeHttpRequest,
  validateOutboundUrl,
  type DnsLookupFn,
  type SafeHttpResponse,
  type SafeRequestOptions,
} from '@agentstudio/platform'

/**
 * 网站抓取同步的纯逻辑层：URL 归一化、HTML 正文提取与带 SSRF 防护的抓取。
 *
 * 出站请求必须走 `@agentstudio/platform` 的 `validateOutboundUrl` + `safeHttpRequest`：
 * 仅 HTTPS:443、禁止 IP 字面量与内网域名、DNS 解析结果逐个检查保留网段、同源重定向最多 2 跳；
 * 这里不另写任何 socket / fetch 请求逻辑，单测通过注入 `request` 与 `dnsLookup` 验证上述约束仍会生效。
 */

export const WEBSITE_FETCH_TIMEOUT_MS = 8_000
export const WEBSITE_FETCH_CONNECT_TIMEOUT_MS = 5_000
export const WEBSITE_FETCH_MAX_BYTES = 2 * 1024 * 1024
export const WEBSITE_MAX_SITES_PER_REQUEST = 20
export const WEBSITE_MAX_EXTRACTED_CHARS = 200_000

/** 仅用于失败记录/请求内去重的尽力归一化键：非法地址退化为去空白后的原串。 */
export function normalizeWebsiteKeyLoose(raw: string): string {
  try {
    return normalizeWebsiteUrl(raw)
  } catch {
    return raw.trim().slice(0, 2048)
  }
}

export type WebsiteFetchErrorCode =
  | 'INVALID_URL'
  | 'OUTBOUND_BLOCKED'
  | 'FETCH_TIMEOUT'
  | 'FETCH_TLS'
  | 'FETCH_NETWORK'
  | 'FETCH_ABORTED'
  | 'REDIRECT_BLOCKED'
  | 'RESPONSE_TOO_LARGE'
  | 'HTTP_ERROR'
  | 'UNSUPPORTED_CONTENT'
  | 'EMPTY_CONTENT'

export class WebsiteFetchError extends Error {
  constructor(
    readonly code: WebsiteFetchErrorCode,
    message: string,
    readonly retryable: boolean,
  ) {
    super(message)
    this.name = 'WebsiteFetchError'
  }
}

export type WebsiteRequestFn = (
  url: string,
  options: SafeRequestOptions,
) => Promise<SafeHttpResponse>

export interface WebsiteFetchOptions {
  selector?: string | null
  dnsLookup?: DnsLookupFn
  request?: WebsiteRequestFn
}

export interface WebsiteFetchResult {
  /** 归一化后的站点地址（去 hash、主机小写、去尾斜杠），用于同库去重。 */
  normalizedUrl: string
  /** 最终抓取地址（重定向后由安全传输层保证同源）。 */
  finalUrl: string
  title: string | null
  text: string
  contentHash: string
}

function stripTrailingSlash(pathname: string): string {
  if (pathname.length <= 1) return '/'
  return pathname.replace(/\/+$/, '')
}

/**
 * 计算站点去重键：主机小写、去掉 hash 与尾斜杠，保留查询串（不同查询串可能是不同页面）。
 * 仅做语法归一化，HTTPS / 端口 / 内网校验由 `validateOutboundUrl` 统一负责。
 */
export function normalizeWebsiteUrl(raw: string): string {
  const input = raw.trim()
  if (input.length === 0 || input.length > 2048) {
    throw new WebsiteFetchError('INVALID_URL', '网站地址长度不合法', false)
  }
  let url: URL
  try {
    url = new URL(input)
  } catch {
    throw new WebsiteFetchError('INVALID_URL', '网站地址格式不正确', false)
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new WebsiteFetchError('INVALID_URL', '网站地址仅支持 https:// 开头', false)
  }
  url.hash = ''
  url.hostname = url.hostname.toLowerCase()
  url.pathname = stripTrailingSlash(url.pathname)
  return url.toString()
}

const BLOCK_TAGS =
  'address|article|aside|blockquote|br|dd|div|dl|dt|fieldset|figcaption|figure|footer|form|h[1-6]|header|hr|li|main|nav|ol|p|pre|section|table|tbody|td|tfoot|th|thead|tr|ul'

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&#x([0-9a-f]+);/gi, (_m, hex: string) => {
      const code = Number.parseInt(hex, 16)
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : ''
    })
    .replace(/&#(\d+);/g, (_m, dec: string) => {
      const code = Number.parseInt(dec, 10)
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : ''
    })
    .replace(/&nbsp;/gi, ' ')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&apos;|&#39;/gi, "'")
    .replace(/&amp;/gi, '&')
}

/** 去掉不参与正文的标签块（脚本、样式、模板、注释等）。 */
function stripNonContent(html: string): string {
  return html
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(
      /<(script|style|noscript|template|svg|canvas|iframe|object|head)\b[\s\S]*?<\/\1\s*>/gi,
      ' ',
    )
}

export function htmlToText(html: string): string {
  const withoutNonContent = stripNonContent(html)
  const withBreaks = withoutNonContent.replace(
    new RegExp(`</?(?:${BLOCK_TAGS})\\b[^>]*>`, 'gi'),
    '\n',
  )
  const stripped = withBreaks.replace(/<[^>]+>/g, ' ')
  const decoded = decodeHtmlEntities(stripped)
  return decoded
    .split('\n')
    .map((line) => line.replace(/[ \t\f\v\u00a0]+/g, ' ').trim())
    .filter((line) => line.length > 0)
    .join('\n')
    .trim()
}

interface SimpleSelector {
  tag: string | null
  id: string | null
  classes: string[]
}

function parseSimpleSelector(token: string): SimpleSelector | null {
  const match = /^([a-z][a-z0-9-]*)?((?:[.#][a-zA-Z0-9_-]+)+)?$/i.exec(token)
  if (!match || (!match[1] && !match[2])) return null
  const selector: SimpleSelector = { tag: match[1]?.toLowerCase() ?? null, id: null, classes: [] }
  for (const part of (match[2] ?? '').match(/[.#][a-zA-Z0-9_-]+/g) ?? []) {
    if (part.startsWith('#')) selector.id = part.slice(1)
    else selector.classes.push(part.slice(1))
  }
  return selector
}

function openingTagMatches(tagHtml: string, selector: SimpleSelector): boolean {
  const tagName = /^<([a-z][a-z0-9-]*)/i.exec(tagHtml)?.[1]?.toLowerCase() ?? null
  if (!tagName) return false
  if (selector.tag && tagName !== selector.tag) return false
  if (selector.id) {
    const id = /\bid\s*=\s*["']([^"']+)["']/i.exec(tagHtml)?.[1]
    if (id !== selector.id) return false
  }
  if (selector.classes.length > 0) {
    const classAttr = /\bclass\s*=\s*["']([^"']*)["']/i.exec(tagHtml)?.[1] ?? ''
    const classes = new Set(classAttr.split(/\s+/).filter(Boolean))
    if (!selector.classes.every((name) => classes.has(name))) return false
  }
  return true
}

/**
 * 支持的最简选择器：`#id`、`.class`、`tag` 及其组合（`div.content`），逗号或空格分隔视为多个备选，
 * 取文档中第一个匹配元素及其内部 HTML；无匹配返回 null（由调用方走 EMPTY_CONTENT）。
 */
export function extractBySelector(html: string, selector: string): string | null {
  const tokens = selector
    .split(/[,\s]+/)
    .map((token) => token.trim())
    .filter(Boolean)
  for (const token of tokens) {
    const simple = parseSimpleSelector(token)
    if (!simple) continue
    const openRegex = /<([a-z][a-z0-9-]*)\b[^>]*>/gi
    let match: RegExpExecArray | null
    while ((match = openRegex.exec(html)) !== null) {
      const openTag = match[0]
      if (!openingTagMatches(openTag, simple)) continue
      const tagName = match[1]!.toLowerCase()
      if (openTag.endsWith('/>')) return ''
      const startInner = match.index + openTag.length
      const tagRegex = new RegExp(`<(/?)${tagName}\\b[^>]*?(/?)>`, 'gi')
      tagRegex.lastIndex = startInner
      let depth = 1
      let inner: RegExpExecArray | null
      while ((inner = tagRegex.exec(html)) !== null) {
        const closing = inner[1] === '/'
        const selfClosing = inner[2] === '/'
        if (selfClosing) continue
        depth += closing ? -1 : 1
        if (depth === 0) return html.slice(startInner, inner.index)
      }
      return html.slice(startInner)
    }
  }
  return null
}

export function extractWebsiteContent(
  html: string,
  selector?: string | null,
): { title: string | null; text: string } {
  const titleMatch = /<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(
    html.replace(/<!--[\s\S]*?-->/g, ' '),
  )
  const titleRaw = titleMatch ? htmlToText(titleMatch[1] ?? '').replace(/\n+/g, ' ') : ''
  const title = titleRaw.length > 0 ? titleRaw.slice(0, 200) : null
  const trimmedSelector = selector?.trim() ?? ''
  let sourceHtml = html
  if (trimmedSelector.length > 0) {
    const matched = extractBySelector(html, trimmedSelector)
    if (matched === null) return { title, text: '' }
    sourceHtml = matched
  }
  const text = htmlToText(sourceHtml).slice(0, WEBSITE_MAX_EXTRACTED_CHARS)
  return { title, text }
}

function mapOutboundRequestError(err: OutboundRequestError): WebsiteFetchError {
  switch (err.code) {
    case 'TIMEOUT':
      return new WebsiteFetchError('FETCH_TIMEOUT', '抓取超时，请稍后重试', true)
    case 'TLS':
      return new WebsiteFetchError('FETCH_TLS', '目标站点 TLS 证书校验失败', false)
    case 'NETWORK':
      return new WebsiteFetchError(
        'FETCH_NETWORK',
        '无法连接目标站点，请检查地址是否可公开访问',
        true,
      )
    case 'ABORTED':
      return new WebsiteFetchError('FETCH_ABORTED', '抓取已中止', true)
    case 'REDIRECT':
      return new WebsiteFetchError('REDIRECT_BLOCKED', '目标站点重定向未通过出站安全校验', false)
    case 'RESPONSE_TOO_LARGE':
      return new WebsiteFetchError('RESPONSE_TOO_LARGE', '页面体积超过 2MB 上限', false)
  }
}

function isTextContentType(contentType: string | undefined): boolean {
  if (!contentType) return true
  const mime = contentType.split(';')[0]!.trim().toLowerCase()
  return (
    mime === '' || mime === 'text/html' || mime === 'application/xhtml+xml' || mime === 'text/plain'
  )
}

/**
 * 通过既有出站安全层抓取单个页面并提取正文。任何失败都抛 `WebsiteFetchError`（带站点级错误码）。
 */
export async function fetchWebsitePage(
  rawUrl: string,
  options: WebsiteFetchOptions = {},
): Promise<WebsiteFetchResult> {
  const normalizedUrl = normalizeWebsiteUrl(rawUrl)
  let target
  try {
    target = await validateOutboundUrl(normalizedUrl, {
      dnsLookup: options.dnsLookup,
      allowQuery: true,
    })
  } catch (err) {
    if (err instanceof OutboundUrlError) {
      throw new WebsiteFetchError(
        'OUTBOUND_BLOCKED',
        `网站地址未通过出站安全校验（${err.reason}）`,
        false,
      )
    }
    throw new WebsiteFetchError('OUTBOUND_BLOCKED', '网站地址未通过出站安全校验', false)
  }

  const request = options.request ?? safeHttpRequest
  let response: SafeHttpResponse
  try {
    response = await request(target.url.toString(), {
      method: 'GET',
      headers: {
        accept: 'text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.1',
        'user-agent': 'AgentStudio-WebsiteSync/1.0',
      },
      timeoutMs: WEBSITE_FETCH_TIMEOUT_MS,
      connectTimeoutMs: WEBSITE_FETCH_CONNECT_TIMEOUT_MS,
      maxBytes: WEBSITE_FETCH_MAX_BYTES,
      allowQuery: true,
      dnsLookup: options.dnsLookup,
    })
  } catch (err) {
    if (err instanceof OutboundRequestError) throw mapOutboundRequestError(err)
    if (err instanceof WebsiteFetchError) throw err
    throw new WebsiteFetchError('FETCH_NETWORK', '抓取失败，请稍后重试', true)
  }

  if (response.status < 200 || response.status >= 300) {
    const retryable = response.status >= 500 || response.status === 429
    throw new WebsiteFetchError('HTTP_ERROR', `目标站点返回 HTTP ${response.status}`, retryable)
  }
  const contentType = response.headers['content-type']
  const contentTypeValue = Array.isArray(contentType) ? contentType[0] : contentType
  if (!isTextContentType(contentTypeValue)) {
    throw new WebsiteFetchError('UNSUPPORTED_CONTENT', '目标页面不是可解析的网页文本', false)
  }
  const html = response.body.toString('utf8')
  const { title, text } = extractWebsiteContent(html, options.selector)
  if (text.trim().length === 0) {
    throw new WebsiteFetchError(
      'EMPTY_CONTENT',
      options.selector?.trim() ? '网页选择器未匹配到正文内容' : '页面未提取到可用正文',
      true,
    )
  }
  const contentHash = createHash('sha256').update(text, 'utf8').digest('hex')
  return {
    normalizedUrl: target.url.toString(),
    finalUrl: target.url.toString(),
    title,
    text,
    contentHash,
  }
}

export function websiteHost(rawUrl: string): string {
  try {
    return new URL(rawUrl).hostname.replace(/^www\./i, '')
  } catch {
    return 'website'
  }
}

export function websiteDocumentName(rawUrl: string): string {
  const host = websiteHost(rawUrl)
  return `${host} - 网站同步`.slice(0, 80)
}
