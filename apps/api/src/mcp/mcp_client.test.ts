import { describe, expect, it } from 'vitest'
import type {
  OutboundStreamResponse,
  DnsLookupFn,
  OutboundStreamTransport,
} from '@agentstudio/platform'
import {
  classifyMcpError,
  createMcpFetch,
  isMcpCacheFresh,
  McpClientError,
  McpFetchError,
  mergeMcpTools,
  MCP_TOOLS_CACHE_TTL_MS,
  MCP_TOOLS_MAX_COUNT,
} from './mcp_client.js'

const publicDns: DnsLookupFn = async () => [{ address: '93.184.216.34', family: 4 }]
const privateDns: DnsLookupFn = async () => [{ address: '10.0.0.8', family: 4 }]

function streamOf(chunks: Buffer[]): AsyncIterable<Buffer> {
  return (async function* () {
    for (const chunk of chunks) yield chunk
  })()
}

function responseOf(input: {
  status?: number
  headers?: Record<string, string | string[] | undefined>
  chunks?: Buffer[]
}): OutboundStreamResponse {
  let aborted = false
  return {
    status: input.status ?? 200,
    headers: input.headers ?? { 'content-type': 'application/json' },
    body: streamOf(input.chunks ?? [Buffer.from('{}')]),
    abort: () => {
      aborted = true
      void aborted
    },
  }
}

describe('mergeMcpTools', () => {
  it('defaults new tools to disabled, preserves existing enabled flags and truncates descriptions', () => {
    const longDescription = 'a'.repeat(1200)
    const merged = mergeMcpTools(
      [
        { name: 'search', description: 'search docs', inputSchema: { type: 'object' } },
        { name: 'fetch', description: longDescription, input_schema: { type: 'object' } },
        { name: 'search', description: 'duplicate', inputSchema: { type: 'object' } },
        { name: '', inputSchema: { type: 'object' } },
        { name: 'bad_schema', description: 'missing schema' },
      ],
      [{ name: 'search', description: '', input_schema: {}, enabled: true }],
    )
    expect(merged.tools.map((tool) => tool.name)).toEqual(['search', 'fetch'])
    expect(merged.tools[0]).toMatchObject({ name: 'search', enabled: true })
    expect(merged.tools[1]?.enabled).toBe(false)
    expect(Array.from(merged.tools[1]!.description)).toHaveLength(1000)
    expect(merged.truncated).toBe(true)
  })

  it('caps tool count at 100 and skips schemas larger than 64 KB or names longer than 128 chars', () => {
    const rawTools: Array<Record<string, unknown>> = Array.from({ length: 105 }, (_, index) => ({
      name: `tool_${index}`,
      description: 'ok',
      inputSchema: { type: 'object' },
    }))
    rawTools[0] = {
      name: 'too_big',
      description: 'ok',
      inputSchema: { type: 'object', description: 'x'.repeat(70 * 1024) },
    }
    rawTools[1] = {
      name: `n${'x'.repeat(128)}`,
      description: 'ok',
      inputSchema: { type: 'object' },
    }
    const merged = mergeMcpTools(rawTools)
    expect(merged.tools).toHaveLength(MCP_TOOLS_MAX_COUNT)
    expect(merged.tools.some((tool) => tool.name === 'too_big')).toBe(false)
    expect(merged.tools.some((tool) => tool.name.startsWith('nx'))).toBe(false)
    expect(merged.truncated).toBe(true)
    expect(merged.tools.every((tool) => tool.enabled === false)).toBe(true)
  })
})

describe('isMcpCacheFresh', () => {
  it('treats cached tools as fresh only within one hour and not from the future', () => {
    const now = Date.now()
    expect(isMcpCacheFresh(new Date(now - 1000), now)).toBe(true)
    expect(isMcpCacheFresh(new Date(now - MCP_TOOLS_CACHE_TTL_MS + 1000), now)).toBe(true)
    expect(isMcpCacheFresh(new Date(now - MCP_TOOLS_CACHE_TTL_MS - 1000), now)).toBe(false)
    expect(isMcpCacheFresh(new Date(now + 5 * 60_000), now)).toBe(false)
    expect(isMcpCacheFresh(null, now)).toBe(false)
  })
})

describe('classifyMcpError', () => {
  it('maps SSRF/redirect errors to VALIDATION_ERROR with sanitized reasons', () => {
    const blocked = classifyMcpError(
      new McpFetchError('OUTBOUND_BLOCKED', 'blocked', 'private_address'),
    )
    expect(blocked).toMatchObject({ code: 'VALIDATION_ERROR', reason: 'private_address' })
    const redirect = classifyMcpError(new McpFetchError('REDIRECT', 'redirect', 'redirect_blocked'))
    expect(redirect).toMatchObject({ code: 'VALIDATION_ERROR', reason: 'redirect_blocked' })
    expect(classifyMcpError(new McpFetchError('TIMEOUT', 'timeout')).code).toBe(
      'MCP_CONNECT_FAILED',
    )
  })

  it('maps 401/403, -32601 and nested causes to stable MCP error codes', () => {
    const unauthorized = Object.assign(new Error('HTTP 401 Unauthorized'), { code: 401 })
    expect(classifyMcpError(unauthorized).code).toBe('MCP_AUTH_FAILED')
    const wrapped = new Error('transport failed', {
      cause: Object.assign(new Error('HTTP 403'), { code: 403 }),
    })
    expect(classifyMcpError(wrapped).code).toBe('MCP_AUTH_FAILED')
    expect(classifyMcpError({ code: -32601, message: 'Method not found' }).code).toBe(
      'MCP_TOOLS_EMPTY',
    )
    expect(classifyMcpError(new McpClientError('MCP_CONNECT_FAILED', 'keep')).code).toBe(
      'MCP_CONNECT_FAILED',
    )
  })
})

describe('createMcpFetch', () => {
  it('blocks private IP literals and private DNS answers before any outbound transport call', async () => {
    let calls = 0
    const transport: OutboundStreamTransport = async () => {
      calls += 1
      return responseOf({})
    }
    const fetchFn = createMcpFetch({ transport, dnsLookup: publicDns })
    await expect(fetchFn('https://127.0.0.1/mcp')).rejects.toMatchObject({
      code: 'OUTBOUND_BLOCKED',
      reason: 'ip_literal',
    })
    const privateFetch = createMcpFetch({ transport, dnsLookup: privateDns })
    await expect(privateFetch('https://mcp.example.test/mcp')).rejects.toMatchObject({
      code: 'OUTBOUND_BLOCKED',
      reason: 'private_address',
    })
    expect(calls).toBe(0)
  })

  it('follows same-origin redirects, preserves queries and rejects cross-origin redirects', async () => {
    const seen: string[] = []
    const transport: OutboundStreamTransport = async (url) => {
      seen.push(url)
      if (seen.length === 1) {
        return responseOf({ status: 302, headers: { location: '/v2/mcp?hop=1' } })
      }
      return responseOf({ status: 200, chunks: [Buffer.from('{"ok":true}')] })
    }
    const fetchFn = createMcpFetch({ transport, dnsLookup: publicDns })
    const response = await fetchFn('https://mcp.example.test/mcp?token=abc', {
      headers: { authorization: 'Bearer test' },
      redirect: 'manual',
    })
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ ok: true })
    expect(seen).toEqual([
      'https://mcp.example.test/mcp?token=abc',
      'https://mcp.example.test/v2/mcp?hop=1',
    ])

    const crossTransport: OutboundStreamTransport = async () =>
      responseOf({ status: 302, headers: { location: 'https://evil.example.test/mcp' } })
    const crossFetch = createMcpFetch({ transport: crossTransport, dnsLookup: publicDns })
    await expect(crossFetch('https://mcp.example.test/mcp')).rejects.toMatchObject({
      code: 'REDIRECT',
      reason: 'redirect_blocked',
    })
  })

  it('enforces the 2 MB response limit and handles 204/streaming bodies', async () => {
    const huge: OutboundStreamTransport = async () => ({
      status: 200,
      headers: {},
      body: (async function* () {
        yield Buffer.alloc(1024 * 1024, 0x61)
        yield Buffer.alloc(1024 * 1024, 0x61)
        yield Buffer.alloc(16, 0x61)
      })(),
      abort: () => undefined,
    })
    const sizeFetch = createMcpFetch({ transport: huge, dnsLookup: publicDns })
    const sizeResponse = await sizeFetch('https://mcp.example.test/mcp')
    await expect(sizeResponse.arrayBuffer()).rejects.toMatchObject({ code: 'RESPONSE_TOO_LARGE' })

    const noContent = createMcpFetch({
      transport: async () => responseOf({ status: 204, chunks: [] }),
      dnsLookup: publicDns,
    })
    const empty = await noContent('https://mcp.example.test/mcp', { method: 'DELETE' })
    expect(empty.status).toBe(204)
    expect(await empty.text()).toBe('')
  })
})
