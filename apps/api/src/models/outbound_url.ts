import dns from 'node:dns'
import https from 'node:https'
import net from 'node:net'

export type DnsLookupFamily = 4 | 6

export interface DnsLookupResult {
  address: string
  family: DnsLookupFamily
}

export type DnsLookupFn = (hostname: string) => Promise<DnsLookupResult[]>

export type OutboundUrlErrorCode = 'VALIDATION_ERROR'

export class OutboundUrlError extends Error {
  constructor(
    readonly code: OutboundUrlErrorCode,
    message: string,
    readonly reason: string,
  ) {
    super(message)
    this.name = 'OutboundUrlError'
  }
}

export type OutboundRequestErrorCode =
  'TIMEOUT' | 'TLS' | 'NETWORK' | 'RESPONSE_TOO_LARGE' | 'REDIRECT'

export class OutboundRequestError extends Error {
  constructor(
    readonly code: OutboundRequestErrorCode,
    message: string,
  ) {
    super(message)
    this.name = 'OutboundRequestError'
  }
}

export interface ValidatedOutboundTarget {
  url: URL
  normalizedUrl: string
  addresses: DnsLookupResult[]
}

export interface ValidateOutboundOptions {
  dnsLookup?: DnsLookupFn
}

export interface SafeRequestOptions {
  method: 'GET' | 'POST'
  headers?: Record<string, string>
  body?: string
  timeoutMs?: number
  maxBytes?: number
  dnsLookup?: DnsLookupFn
}

export interface SafeHttpResponse {
  status: number
  headers: Record<string, string | string[] | undefined>
  body: Buffer
}

const BLOCKED_SUBNETS_V4: Array<[string, number]> = [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
]

const BLOCKED_SUBNETS_V6: Array<[string, number]> = [
  ['::', 128],
  ['::1', 128],
  ['fc00::', 7],
  ['fe80::', 10],
  ['2001:db8::', 32],
  ['ff00::', 8],
]

const blockedList = new net.BlockList()
for (const [network, prefix] of BLOCKED_SUBNETS_V4) {
  blockedList.addSubnet(network, prefix, 'ipv4')
}
for (const [network, prefix] of BLOCKED_SUBNETS_V6) {
  blockedList.addSubnet(network, prefix, 'ipv6')
}

export function isBlockedIp(address: string): boolean {
  const normalized = address.toLowerCase()
  if (net.isIPv4(normalized)) {
    return blockedList.check(normalized, 'ipv4')
  }
  if (net.isIPv6(normalized)) {
    if (normalized.startsWith('::ffff:')) return true
    return blockedList.check(normalized, 'ipv6')
  }
  return true
}

export async function defaultDnsLookup(hostname: string): Promise<DnsLookupResult[]> {
  const records = await dns.promises.lookup(hostname, { all: true, verbatim: true })
  return records.map((record) => ({
    address: record.address,
    family: record.family === 6 ? 6 : 4,
  }))
}

/**
 * D21 outbound URL validation: HTTPS only on 443, no embedded credentials, no IP literals,
 * public hostname only, and every resolved A/AAAA record must fall outside blocked subnets.
 */
export async function validateOutboundUrl(
  raw: string,
  options: ValidateOutboundOptions = {},
): Promise<ValidatedOutboundTarget> {
  const input = raw.trim()
  if (input.length === 0 || input.length > 2048) {
    throw new OutboundUrlError('VALIDATION_ERROR', 'Base URL 长度不合法', 'invalid_url')
  }
  let url: URL
  try {
    url = new URL(input)
  } catch {
    throw new OutboundUrlError('VALIDATION_ERROR', 'Base URL 格式不正确', 'invalid_url')
  }
  if (url.protocol !== 'https:') {
    throw new OutboundUrlError('VALIDATION_ERROR', 'Base URL 仅支持 HTTPS', 'https_required')
  }
  if (url.port !== '' && url.port !== '443') {
    throw new OutboundUrlError('VALIDATION_ERROR', 'Base URL 仅允许 443 端口', 'port_not_allowed')
  }
  if (url.username || url.password) {
    throw new OutboundUrlError(
      'VALIDATION_ERROR',
      'Base URL 不允许包含认证信息',
      'credentials_not_allowed',
    )
  }
  if (url.search || url.hash) {
    throw new OutboundUrlError('VALIDATION_ERROR', 'Base URL 不允许包含查询或片段', 'invalid_url')
  }
  const hostname = url.hostname.toLowerCase()
  const bareHost =
    hostname.startsWith('[') && hostname.endsWith(']') ? hostname.slice(1, -1) : hostname
  if (net.isIP(bareHost)) {
    throw new OutboundUrlError('VALIDATION_ERROR', 'Base URL 不允许使用 IP 地址', 'ip_literal')
  }
  if (
    bareHost === 'localhost' ||
    bareHost.endsWith('.localhost') ||
    bareHost.endsWith('.local') ||
    bareHost.endsWith('.internal') ||
    !bareHost.includes('.')
  ) {
    throw new OutboundUrlError('VALIDATION_ERROR', 'Base URL 不允许使用内网域名', 'internal_host')
  }

  const lookup = options.dnsLookup ?? defaultDnsLookup
  let records: DnsLookupResult[]
  try {
    records = await lookup(bareHost)
  } catch {
    throw new OutboundUrlError('VALIDATION_ERROR', 'Base URL 域名无法解析', 'dns_failed')
  }
  if (records.length === 0) {
    throw new OutboundUrlError('VALIDATION_ERROR', 'Base URL 域名无法解析', 'dns_failed')
  }
  for (const record of records) {
    if (
      (record.family !== 4 && record.family !== 6) ||
      net.isIP(record.address) === 0 ||
      isBlockedIp(record.address)
    ) {
      throw new OutboundUrlError(
        'VALIDATION_ERROR',
        'Base URL 解析到私网或保留地址',
        'private_address',
      )
    }
  }

  url.pathname = url.pathname.replace(/\/+$/, '') || '/'
  const normalizedUrl = url.origin + (url.pathname === '/' ? '' : url.pathname)
  return { url, normalizedUrl, addresses: records }
}

function rawRequest(
  target: ValidatedOutboundTarget,
  options: SafeRequestOptions,
): Promise<SafeHttpResponse> {
  return new Promise((resolve, reject) => {
    const timeoutMs = options.timeoutMs ?? 10_000
    const maxBytes = options.maxBytes ?? 5 * 1024 * 1024
    const first = target.addresses.find((record) => record.family === 4) ?? target.addresses[0]
    if (!first) {
      reject(new OutboundRequestError('NETWORK', 'no validated address'))
      return
    }
    const lookup = ((
      _hostname: string,
      lookupOptions: dns.LookupOptions,
      callback: (...args: unknown[]) => void,
    ) => {
      if (typeof lookupOptions === 'object' && lookupOptions.all) {
        const ordered = [
          ...target.addresses.filter((record) => record.family === 4),
          ...target.addresses.filter((record) => record.family === 6),
        ]
        callback(
          null,
          ordered.map((record) => ({ address: record.address, family: record.family })),
        )
        return
      }
      callback(null, first.address, first.family)
    }) as unknown as import('node:https').RequestOptions['lookup']

    const headers: Record<string, string> = { ...options.headers }
    const bodyBuffer = options.body === undefined ? undefined : Buffer.from(options.body, 'utf8')
    if (bodyBuffer) headers['content-length'] = String(bodyBuffer.byteLength)

    let settled = false
    let timedOut = false
    const fail = (error: OutboundRequestError) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      reject(error)
    }

    const req = https.request(
      {
        hostname: target.url.hostname,
        port: 443,
        path: `${target.url.pathname}${target.url.search}`,
        method: options.method,
        headers,
        servername: target.url.hostname,
        lookup,
      },
      (res) => {
        const chunks: Buffer[] = []
        let total = 0
        res.on('data', (chunk: Buffer | string) => {
          const buffer = typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk
          total += buffer.byteLength
          if (total > maxBytes) {
            res.destroy()
            fail(new OutboundRequestError('RESPONSE_TOO_LARGE', 'upstream response too large'))
            return
          }
          chunks.push(buffer)
        })
        res.on('end', () => {
          if (settled) return
          settled = true
          clearTimeout(timer)
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            body: Buffer.concat(chunks),
          })
        })
        res.on('error', (err: Error) => fail(mapRequestError(err, timedOut)))
      },
    )

    const timer = setTimeout(() => {
      timedOut = true
      req.destroy()
      fail(new OutboundRequestError('TIMEOUT', 'upstream request timeout'))
    }, timeoutMs)

    req.on('error', (err: Error) => fail(mapRequestError(err, timedOut)))
    if (bodyBuffer) req.write(bodyBuffer)
    req.end()
  })
}

function mapRequestError(err: Error, timedOut: boolean): OutboundRequestError {
  if (timedOut) return new OutboundRequestError('TIMEOUT', 'upstream request timeout')
  const code = (err as NodeJS.ErrnoException).code ?? ''
  if (
    code.startsWith('CERT_') ||
    code.startsWith('ERR_TLS_') ||
    code.includes('SELF_SIGNED') ||
    code.includes('UNABLE_TO_VERIFY') ||
    code.includes('HOSTNAME_MISMATCH') ||
    code === 'DEPTH_ZERO_SELF_SIGNED_CERT'
  ) {
    return new OutboundRequestError('TLS', 'upstream TLS verification failed')
  }
  if (code === 'ETIMEDOUT' || code === 'ESOCKETTIMEDOUT') {
    return new OutboundRequestError('TIMEOUT', 'upstream request timeout')
  }
  return new OutboundRequestError('NETWORK', 'upstream network error')
}

/**
 * Performs a pinned HTTPS request after validation. Redirects are followed at most twice,
 * only to the same origin, and each hop is fully re-validated (D21).
 */
export async function safeHttpRequest(
  initialUrl: string,
  options: SafeRequestOptions,
): Promise<SafeHttpResponse> {
  let target = await validateOutboundUrl(initialUrl, { dnsLookup: options.dnsLookup })
  let method = options.method
  let body = options.body
  const origin = target.url.origin
  for (let hop = 0; hop <= 2; hop += 1) {
    const response = await rawRequest(target, { ...options, method, body })
    const location = response.headers.location
    if (
      [301, 302, 303, 307, 308].includes(response.status) &&
      typeof location === 'string' &&
      location.length > 0
    ) {
      if (hop === 2) {
        throw new OutboundRequestError('REDIRECT', 'too many redirects')
      }
      const nextUrl = new URL(location, target.url)
      if (nextUrl.origin !== origin) {
        throw new OutboundRequestError('REDIRECT', 'cross-origin redirect blocked')
      }
      target = await validateOutboundUrl(nextUrl.toString(), { dnsLookup: options.dnsLookup })
      if (
        response.status === 303 ||
        ((response.status === 301 || response.status === 302) && method === 'POST')
      ) {
        method = 'GET'
        body = undefined
      }
      continue
    }
    return response
  }
  throw new OutboundRequestError('REDIRECT', 'too many redirects')
}
