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
  'TIMEOUT' | 'TLS' | 'NETWORK' | 'RESPONSE_TOO_LARGE' | 'REDIRECT' | 'ABORTED'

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
  /** Allow a query string on request URLs (tool endpoints); base URLs remain query-free. */
  allowQuery?: boolean
}

export type OutboundHttpMethod = 'GET' | 'HEAD' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'

export interface SafeRequestOptions {
  method: OutboundHttpMethod
  headers?: Record<string, string>
  body?: string
  timeoutMs?: number
  /** Deadline for establishing the TCP/TLS connection; falls back to timeoutMs. */
  connectTimeoutMs?: number
  maxBytes?: number
  allowQuery?: boolean
  dnsLookup?: DnsLookupFn
  signal?: AbortSignal
}

export interface SafeHttpResponse {
  status: number
  headers: Record<string, string | string[] | undefined>
  body: Buffer
}

/** Incremental response returned by the streaming outbound transport. */
export interface OutboundStreamResponse {
  status: number
  headers: Record<string, string | string[] | undefined>
  body: AsyncIterable<Buffer>
  abort: () => void
}

export type OutboundStreamTransport = (
  url: string,
  options: SafeRequestOptions,
) => Promise<OutboundStreamResponse>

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
 * Outbound URL validation: HTTPS only on 443, no embedded credentials, no IP literals,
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
  if (url.hash || (!options.allowQuery && url.search)) {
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

/**
 * Resolves and validates a redirect hop. Cross-origin hops are rejected to prevent credential
 * leakage; same-origin hops are re-validated with the full SSRF guard on every hop.
 */
export async function validateOutboundRedirect(
  currentUrl: URL,
  location: string,
  options: ValidateOutboundOptions = {},
): Promise<ValidatedOutboundTarget> {
  let nextUrl: URL
  try {
    nextUrl = new URL(location, currentUrl)
  } catch {
    throw new OutboundRequestError('REDIRECT', 'invalid redirect location')
  }
  if (nextUrl.origin !== currentUrl.origin) {
    throw new OutboundRequestError('REDIRECT', 'cross-origin redirect blocked')
  }
  return validateOutboundUrl(nextUrl.toString(), options)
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
    let aborted = false
    let connectTimer: NodeJS.Timeout | undefined
    const clearConnectTimer = () => {
      if (connectTimer) clearTimeout(connectTimer)
      connectTimer = undefined
    }
    const onAbort = () => {
      aborted = true
      req.destroy()
      fail(new OutboundRequestError('ABORTED', 'upstream request aborted'))
    }
    const fail = (error: OutboundRequestError) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      clearConnectTimer()
      options.signal?.removeEventListener('abort', onAbort)
      reject(error)
    }
    if (options.signal?.aborted) {
      reject(new OutboundRequestError('ABORTED', 'upstream request aborted'))
      return
    }
    options.signal?.addEventListener('abort', onAbort, { once: true })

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
        clearConnectTimer()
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
          clearConnectTimer()
          options.signal?.removeEventListener('abort', onAbort)
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            body: Buffer.concat(chunks),
          })
        })
        res.on('error', (err: Error) => fail(mapRequestError(err, timedOut, aborted)))
      },
    )

    const timer = setTimeout(() => {
      timedOut = true
      req.destroy()
      fail(new OutboundRequestError('TIMEOUT', 'upstream request timeout'))
    }, timeoutMs)

    req.once('socket', (socket) => {
      if (!socket.connecting) {
        clearConnectTimer()
        return
      }
      socket.once('secureConnect', clearConnectTimer)
      socket.once('close', clearConnectTimer)
    })
    connectTimer = setTimeout(() => {
      timedOut = true
      req.destroy()
      fail(new OutboundRequestError('TIMEOUT', 'upstream connection timeout'))
    }, options.connectTimeoutMs ?? timeoutMs)

    req.on('error', (err: Error) => fail(mapRequestError(err, timedOut, aborted)))
    if (bodyBuffer) req.write(bodyBuffer)
    req.end()
  })
}

function mapRequestError(err: Error, timedOut: boolean, aborted = false): OutboundRequestError {
  if (aborted) return new OutboundRequestError('ABORTED', 'upstream request aborted')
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

function rawStreamRequest(
  target: ValidatedOutboundTarget,
  options: SafeRequestOptions,
): Promise<OutboundStreamResponse> {
  return new Promise((resolve, reject) => {
    const timeoutMs = options.timeoutMs ?? 30_000
    const maxBytes = options.maxBytes ?? 5 * 1024 * 1024
    const first = target.addresses.find((record) => record.family === 4) ?? target.addresses[0]
    if (!first) {
      reject(new OutboundRequestError('NETWORK', 'no validated address'))
      return
    }
    if (options.signal?.aborted) {
      reject(new OutboundRequestError('ABORTED', 'upstream request aborted'))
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
    let aborted = false
    let activeRes: import('node:http').IncomingMessage | null = null
    let activeReq: import('node:http').ClientRequest | null = null
    const abortUpstream = () => {
      activeRes?.destroy()
      activeReq?.destroy()
    }
    const onAbort = () => {
      aborted = true
      abortUpstream()
      fail(new OutboundRequestError('ABORTED', 'upstream request aborted'))
    }
    const cleanup = () => {
      clearTimeout(timer)
      options.signal?.removeEventListener('abort', onAbort)
    }
    const fail = (error: OutboundRequestError) => {
      if (settled) return
      settled = true
      cleanup()
      reject(error)
    }

    const req = https.request(
      {
        hostname: target.url.hostname,
        port: 443,
        path: `${target.url.pathname}${target.url.search}`,
        method: options.method,
        headers: { ...headers, accept: headers.accept ?? 'text/event-stream' },
        servername: target.url.hostname,
        lookup,
      },
      (res) => {
        activeRes = res
        if (settled) {
          res.destroy()
          return
        }
        settled = true
        clearTimeout(timer)
        const status = res.statusCode ?? 0
        const responseHeaders = res.headers
        const abort = () => {
          res.destroy()
          req.destroy()
        }
        const body = (async function* iterate(): AsyncGenerator<Buffer> {
          const queue: Buffer[] = []
          let ended = false
          let total = 0
          let failure: OutboundRequestError | null = null
          let wake: (() => void) | null = null
          const notify = () => {
            const fn = wake
            wake = null
            fn?.()
          }
          const onData = (chunk: Buffer | string) => {
            const buffer = typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk
            total += buffer.byteLength
            if (total > maxBytes) {
              failure = new OutboundRequestError(
                'RESPONSE_TOO_LARGE',
                'upstream response too large',
              )
              res.destroy()
              notify()
              return
            }
            queue.push(buffer)
            res.pause()
            notify()
          }
          const onEnd = () => {
            ended = true
            notify()
          }
          const onError = (err: Error) => {
            failure = mapRequestError(err, timedOut, aborted || options.signal?.aborted === true)
            ended = true
            notify()
          }
          const onClose = () => {
            if (!ended) {
              failure ??= new OutboundRequestError(
                aborted ? 'ABORTED' : 'NETWORK',
                aborted ? 'upstream request aborted' : 'upstream connection closed',
              )
              ended = true
              notify()
            }
          }
          res.on('data', onData)
          res.on('end', onEnd)
          res.on('error', onError)
          res.on('close', onClose)
          try {
            while (true) {
              if (queue.length > 0) {
                const chunk = queue.shift()!
                yield chunk
                if (queue.length === 0 && !ended) res.resume()
                continue
              }
              if (failure) throw failure
              if (ended) return
              await new Promise<void>((resolveWake) => {
                wake = resolveWake
              })
            }
          } finally {
            res.off('data', onData)
            res.off('end', onEnd)
            res.off('error', onError)
            res.off('close', onClose)
            options.signal?.removeEventListener('abort', onAbort)
            if (!ended) res.destroy()
          }
        })()
        resolve({ status, headers: responseHeaders, body, abort })
      },
    )
    activeReq = req
    const timer = setTimeout(() => {
      timedOut = true
      req.destroy()
      fail(new OutboundRequestError('TIMEOUT', 'upstream request timeout'))
    }, timeoutMs)
    if (options.signal?.aborted) {
      onAbort()
      return
    }
    options.signal?.addEventListener('abort', onAbort, { once: true })
    req.on('error', (err: Error) =>
      fail(mapRequestError(err, timedOut, aborted || options.signal?.aborted === true)),
    )
    if (bodyBuffer) req.write(bodyBuffer)
    req.end()
  })
}

/**
 * Streaming outbound transport used by the model gateway. Applies the same pinned-DNS and
 * HTTPS:443 SSRF validation as safeHttpRequest, follows at most two same-origin redirects, and
 * exposes an abort handle so stopping a chat immediately releases the upstream connection.
 */
export async function safeHttpRequestStream(
  initialUrl: string,
  options: SafeRequestOptions,
): Promise<OutboundStreamResponse> {
  let target = await validateOutboundUrl(initialUrl, {
    dnsLookup: options.dnsLookup,
    allowQuery: options.allowQuery,
  })
  let method = options.method
  let body = options.body
  for (let hop = 0; hop <= 2; hop += 1) {
    const response = await rawStreamRequest(target, { ...options, method, body })
    const location = response.headers.location
    if (
      [301, 302, 303, 307, 308].includes(response.status) &&
      typeof location === 'string' &&
      location.length > 0
    ) {
      response.abort()
      if (hop === 2) {
        throw new OutboundRequestError('REDIRECT', 'too many redirects')
      }
      target = await validateOutboundRedirect(target.url, location, {
        dnsLookup: options.dnsLookup,
        allowQuery: options.allowQuery,
      })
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

/**
 * Performs a pinned HTTPS request after validation. Redirects are followed at most twice,
 * only to the same origin, and each hop is fully re-validated.
 */
export async function safeHttpRequest(
  initialUrl: string,
  options: SafeRequestOptions,
): Promise<SafeHttpResponse> {
  let target = await validateOutboundUrl(initialUrl, {
    dnsLookup: options.dnsLookup,
    allowQuery: options.allowQuery,
  })
  let method = options.method
  let body = options.body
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
      target = await validateOutboundRedirect(target.url, location, {
        dnsLookup: options.dnsLookup,
        allowQuery: options.allowQuery,
      })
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
