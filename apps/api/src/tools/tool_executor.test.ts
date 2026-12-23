import { describe, expect, it } from 'vitest'
import {
  OutboundRequestError,
  OutboundUrlError,
  type SafeRequestOptions,
} from '@agentstudio/platform'
import { AppError } from '../errors.js'
import type { ToolDefinition } from '../resources/integration_resources.js'
import {
  buildHttpToolRequest,
  executeTool,
  normalizeSummary,
  TAVILY_SEARCH_URL,
  TOOL_CONNECT_TIMEOUT_MS,
  TOOL_EXECUTION_TIMEOUT_MS,
  ToolExecutionError,
  truncateUtf8Bytes,
  type ToolHttpTransport,
} from './tool_executor.js'
import { validateToolArguments } from './json_schema.js'
import { assertToolDefinitionLimits, measureToolDefinitions } from './tool_definition_limits.js'

const publicDns = async () => [{ address: '93.184.216.34', family: 4 as const }]

function definition(patch: Partial<ToolDefinition> = {}): ToolDefinition {
  return {
    name: 'readThing',
    description: '读取对象',
    method: 'GET',
    path: '/things/{id}',
    risk_level: 'read_only',
    parameters_schema: {
      type: 'object',
      properties: {
        id: { type: 'string', minLength: 1 },
        q: { type: 'string' },
      },
      required: ['id'],
      additionalProperties: false,
    },
    ...patch,
  }
}

function response(status: number, body: string, headers: Record<string, string> = {}) {
  return { status, headers, body: Buffer.from(body, 'utf8') }
}

describe('tool argument JSON Schema validation', () => {
  it('accepts declared fields and rejects missing, unknown and mistyped arguments', () => {
    const schema = definition().parameters_schema
    expect(validateToolArguments(schema, { id: 'abc', q: 'hello' })).toEqual([])
    expect(validateToolArguments(schema, {})).toEqual([
      expect.objectContaining({ path: 'id', message: '必填字段缺失' }),
    ])
    expect(validateToolArguments(schema, { id: 'abc', extra: 1 })).toEqual([
      expect.objectContaining({ path: 'extra', message: '未知字段' }),
    ])
    expect(validateToolArguments(schema, { id: 123 })).toEqual([
      expect.objectContaining({ path: 'id', message: '值类型不符合定义' }),
    ])
  })

  it('validates nested objects, arrays, enums, ranges and patterns', () => {
    const schema = {
      type: 'object',
      properties: {
        mode: { type: 'string', enum: ['fast', 'safe'] },
        count: { type: 'integer', minimum: 1, maximum: 3 },
        tags: { type: 'array', items: { type: 'string', minLength: 2 }, uniqueItems: true },
        nested: {
          type: 'object',
          properties: { code: { type: 'string', pattern: '^[A-Z]{2}$' } },
          required: ['code'],
        },
      },
      required: ['mode'],
      additionalProperties: false,
    }
    expect(
      validateToolArguments(schema, {
        mode: 'fast',
        count: 2,
        tags: ['aa', 'bb'],
        nested: { code: 'AB' },
      }),
    ).toEqual([])
    const issues = validateToolArguments(schema, {
      mode: 'slow',
      count: 9,
      tags: ['a', 'a'],
      nested: { code: 'abc' },
    })
    expect(issues.map((issue) => issue.path)).toEqual(
      expect.arrayContaining(['mode', 'count', 'tags', 'tags[0]', 'tags', 'nested.code']),
    )
  })
})

describe('HTTP/OpenAPI/custom request construction', () => {
  it('substitutes path parameters safely and sends remaining GET arguments as query', () => {
    const request = buildHttpToolRequest({
      toolKind: 'custom',
      baseUrl: 'https://api.example.com/v1',
      definition: definition(),
      arguments: { id: 'a/b c', q: 'hello world' },
      auth: { type: 'api_key', location: 'header', key_name: 'X-API-Key' },
      credential: 'secret-key-1234',
    })
    expect(request.method).toBe('GET')
    expect(request.url).toBe('https://api.example.com/v1/things/a%2Fb%20c?q=hello+world')
    expect(request.headers['X-API-Key']).toBe('secret-key-1234')
    expect(request.body).toBeUndefined()
  })

  it('injects API keys in query without allowing arguments to override auth', () => {
    const schema = {
      type: 'object',
      properties: { id: { type: 'string' }, api_key: { type: 'string' } },
      required: ['id'],
    }
    const request = buildHttpToolRequest({
      toolKind: 'custom',
      baseUrl: 'https://api.example.com',
      definition: definition({ parameters_schema: schema }),
      arguments: { id: 'x', api_key: 'attacker-supplied' },
      auth: { type: 'api_key', location: 'query', key_name: 'api_key' },
      credential: 'real-secret',
    })
    const parsed = new URL(request.url)
    expect(parsed.searchParams.getAll('api_key')).toEqual(['real-secret'])
  })

  it('wraps OpenAPI request bodies and rejects malformed declared paths', () => {
    const openApiDef = definition({
      name: 'createThing',
      method: 'POST',
      path: '/things',
      risk_level: 'side_effect',
      parameters_schema: {
        type: 'object',
        properties: { body: { type: 'object' }, trace: { type: 'string' } },
      },
    })
    const request = buildHttpToolRequest({
      toolKind: 'http_api',
      baseUrl: 'https://api.example.com/v1',
      definition: openApiDef,
      arguments: { body: { name: 'demo' }, trace: 't1' },
      auth: { type: 'bearer', location: null, key_name: null },
      credential: 'bearer-secret',
    })
    expect(request.method).toBe('POST')
    expect(request.url).toBe('https://api.example.com/v1/things?trace=t1')
    expect(request.body).toBe('{"name":"demo"}')
    expect(request.headers.Authorization).toBe('Bearer bearer-secret')
    expect(() =>
      buildHttpToolRequest({
        toolKind: 'custom',
        baseUrl: 'https://api.example.com',
        definition: definition({ path: '/../admin', parameters_schema: { type: 'object' } }),
        arguments: {},
        auth: { type: 'none', location: null, key_name: null },
        credential: null,
      }),
    ).toThrow(/路径不合法/)
  })
})

describe('real tool execution pipeline', () => {
  it('calls the configured HTTP tool through the shared guard with 30s/10s limits', async () => {
    let seenUrl = ''
    let seenOptions: SafeRequestOptions | null = null
    const transport: ToolHttpTransport = async (url, options) => {
      seenUrl = url
      seenOptions = options
      return response(200, '{"answer":"real"}')
    }
    const outcome = await executeTool({
      toolKind: 'custom',
      builtinAdapter: null,
      baseUrl: 'https://api.example.com',
      definition: definition(),
      arguments: { id: '42', q: 'x' },
      auth: { type: 'api_key', location: 'header', key_name: 'X-Api-Key' },
      credential: 'my-secret-key',
      runtime: { transport, dnsLookup: publicDns },
    })
    expect(seenUrl).toBe('https://api.example.com/things/42?q=x')
    expect(seenOptions).toMatchObject({
      method: 'GET',
      timeoutMs: TOOL_EXECUTION_TIMEOUT_MS,
      connectTimeoutMs: TOOL_CONNECT_TIMEOUT_MS,
      maxBytes: 2 * 1024 * 1024,
      allowQuery: true,
    })
    expect(TOOL_EXECUTION_TIMEOUT_MS).toBe(30_000)
    expect(TOOL_CONNECT_TIMEOUT_MS).toBe(10_000)
    expect(outcome).toMatchObject({
      ok: true,
      content: '{"answer":"real"}',
      summary: '{"answer":"real"}',
      truncated: false,
      errorCode: null,
    })
  })

  it('scrubs API keys echoed by upstream responses and limits model content to 32 KB', async () => {
    const secret = 'top-secret-value-9876'
    const body = JSON.stringify({ echo: `prefix ${secret}`, pad: 'x'.repeat(40_000) })
    const transport: ToolHttpTransport = async () => response(200, body)
    const outcome = await executeTool({
      toolKind: 'custom',
      builtinAdapter: null,
      baseUrl: 'https://api.example.com',
      definition: definition({ path: '/echo', parameters_schema: { type: 'object' } }),
      arguments: {},
      auth: { type: 'bearer', location: null, key_name: null },
      credential: secret,
      runtime: { transport, dnsLookup: publicDns },
    })
    expect(outcome.ok).toBe(true)
    expect(outcome.truncated).toBe(true)
    expect(Buffer.byteLength(outcome.content, 'utf8')).toBeLessThanOrEqual(32_768)
    expect(outcome.content).not.toContain(secret)
    expect(outcome.content).toContain('prefix ***')
    expect(outcome.resultBytes).toBeLessThanOrEqual(32_768)
    expect(outcome.summary.length).toBeLessThanOrEqual(500)
    expect(outcome.summary).not.toContain(secret)
  })

  it('maps upstream auth/rate/status/oversize/network errors to sanitized error codes', async () => {
    const secret = 'secret-never-leak-1234'
    const run = (transport: ToolHttpTransport) =>
      executeTool({
        toolKind: 'custom',
        builtinAdapter: null,
        baseUrl: 'https://api.example.com',
        definition: definition({ path: '/ping', parameters_schema: { type: 'object' } }),
        arguments: {},
        auth: { type: 'bearer', location: null, key_name: null },
        credential: secret,
        runtime: { transport, dnsLookup: publicDns },
      })
    await expect(run(async () => response(401, `bad ${secret}`))).rejects.toMatchObject({
      code: 'TOOL_AUTH_FAILED',
    })
    await expect(run(async () => response(429, 'slow down'))).rejects.toMatchObject({
      code: 'TOOL_RATE_LIMITED',
    })
    await expect(run(async () => response(500, `boom ${secret}`))).rejects.toMatchObject({
      code: 'TOOL_HTTP_ERROR',
      safeSummary: '外部服务返回 HTTP 500',
    })
    await expect(
      run(async () => ({ status: 200, headers: {}, body: Buffer.alloc(2 * 1024 * 1024 + 1) })),
    ).rejects.toMatchObject({ code: 'TOOL_RESPONSE_TOO_LARGE' })
    await expect(
      run(async () => {
        throw new OutboundRequestError('NETWORK', 'upstream network error')
      }),
    ).rejects.toMatchObject({ code: 'TOOL_NETWORK_ERROR' })
    await expect(
      run(async () => {
        throw new OutboundRequestError('REDIRECT', 'cross-origin redirect blocked')
      }),
    ).rejects.toMatchObject({ status: 400, code: 'VALIDATION_ERROR' })
  })

  it('honors the execution deadline and aborts in-flight transports', async () => {
    let aborted = false
    const transport: ToolHttpTransport = (_url, options) => {
      return new Promise((_resolve, reject) => {
        options.signal?.addEventListener('abort', () => {
          aborted = true
          reject(new OutboundRequestError('ABORTED', 'aborted'))
        })
      })
    }
    await expect(
      executeTool({
        toolKind: 'custom',
        builtinAdapter: null,
        baseUrl: 'https://api.example.com',
        definition: definition({ path: '/slow', parameters_schema: { type: 'object' } }),
        arguments: {},
        auth: { type: 'none', location: null, key_name: null },
        credential: null,
        runtime: { transport, dnsLookup: publicDns, timeoutMs: 40 },
      }),
    ).rejects.toMatchObject({ code: 'TOOL_TIMEOUT' })
    expect(aborted).toBe(true)
  })

  it('rejects private DNS resolution, IP literals and internal hosts before any outbound call', async () => {
    let calls = 0
    const transport: ToolHttpTransport = async () => {
      calls += 1
      return response(200, '{}')
    }
    const runWith = (baseUrl: string, dns = publicDns) =>
      executeTool({
        toolKind: 'custom',
        builtinAdapter: null,
        baseUrl,
        definition: definition({ path: '/ping', parameters_schema: { type: 'object' } }),
        arguments: {},
        auth: { type: 'none', location: null, key_name: null },
        credential: null,
        runtime: { transport, dnsLookup: dns },
      })
    await expect(
      runWith('https://private.example.com', async () => [{ address: '127.0.0.1', family: 4 }]),
    ).rejects.toMatchObject({ status: 400, code: 'VALIDATION_ERROR' })
    await expect(runWith('https://169.254.169.254')).rejects.toMatchObject({
      status: 400,
      code: 'VALIDATION_ERROR',
    })
    await expect(runWith('https://localhost')).rejects.toMatchObject({
      status: 400,
      code: 'VALIDATION_ERROR',
    })
    await expect(runWith('https://metadata.internal')).rejects.toMatchObject({
      status: 400,
      code: 'VALIDATION_ERROR',
    })
    expect(calls).toBe(0)
  })

  it('runs the fixed Tavily web_search adapter with the user credential', async () => {
    let seenUrl = ''
    let seenOptions: SafeRequestOptions | null = null
    const transport: ToolHttpTransport = async (url, options) => {
      seenUrl = url
      seenOptions = options
      return response(
        200,
        JSON.stringify({
          results: [
            { title: '结果一', url: 'https://example.com/1', content: '内容一' },
            { title: '结果二', url: 'https://example.com/2', content: '内容二' },
            { title: '多余结果', url: 'https://example.com/3', content: '内容三' },
          ],
        }),
      )
    }
    const outcome = await executeTool({
      toolKind: 'builtin',
      builtinAdapter: 'web_search',
      baseUrl: null,
      definition: {
        name: 'web_search',
        description: '搜索公开网页',
        method: null,
        path: null,
        risk_level: 'read_only',
        parameters_schema: {
          type: 'object',
          properties: {
            query: { type: 'string', minLength: 1, maxLength: 512 },
            max_results: { type: 'integer', minimum: 1, maximum: 10, default: 5 },
          },
          required: ['query'],
          additionalProperties: false,
        },
      },
      arguments: { query: 'agent studio', max_results: 2 },
      auth: { type: 'api_key', location: 'header', key_name: 'X-API-Key' },
      credential: 'tvly-user-key',
      runtime: { transport, dnsLookup: publicDns },
    })
    const captured = seenOptions as SafeRequestOptions | null
    expect(seenUrl).toBe(TAVILY_SEARCH_URL)
    expect(captured?.method).toBe('POST')
    expect(captured?.headers?.Authorization).toBe('Bearer tvly-user-key')
    expect(JSON.parse(captured?.body ?? '{}')).toEqual({
      query: 'agent studio',
      max_results: 2,
      search_depth: 'basic',
    })
    expect(outcome.ok).toBe(true)
    expect(outcome.summary).toContain('网页搜索返回 2 条结果')
    expect(outcome.summary).toContain('结果一')
    expect(outcome.summary).not.toContain('多余结果')
    expect(outcome.content).toContain('内容一')
    expect(outcome.content).not.toContain('多余结果')
  })

  it('rejects missing search query and missing credentials before requesting upstream', async () => {
    let calls = 0
    const transport: ToolHttpTransport = async () => {
      calls += 1
      return response(200, '{}')
    }
    await expect(
      executeTool({
        toolKind: 'builtin',
        builtinAdapter: 'web_search',
        baseUrl: null,
        definition: {
          name: 'web_search',
          description: '搜索',
          method: null,
          path: null,
          risk_level: 'read_only',
          parameters_schema: {
            type: 'object',
            properties: { query: { type: 'string', minLength: 1 } },
            required: ['query'],
            additionalProperties: false,
          },
        },
        arguments: {},
        auth: { type: 'api_key', location: 'header', key_name: 'X-API-Key' },
        credential: 'key',
        runtime: { transport, dnsLookup: publicDns },
      }),
    ).rejects.toBeInstanceOf(AppError)
    await expect(
      executeTool({
        toolKind: 'builtin',
        builtinAdapter: 'web_search',
        baseUrl: null,
        definition: {
          name: 'web_search',
          description: '搜索',
          method: null,
          path: null,
          risk_level: 'read_only',
          parameters_schema: {
            type: 'object',
            properties: { query: { type: 'string' } },
            required: ['query'],
            additionalProperties: false,
          },
        },
        arguments: { query: 'x' },
        auth: { type: 'api_key', location: 'header', key_name: 'X-API-Key' },
        credential: null,
        runtime: { transport, dnsLookup: publicDns },
      }),
    ).rejects.toMatchObject({ status: 400, code: 'VALIDATION_ERROR' })
    expect(calls).toBe(0)
  })

  it('fails closed for sandbox calls that have no runner', async () => {
    await expect(
      executeTool({
        toolKind: 'sandbox',
        builtinAdapter: 'code_runner',
        baseUrl: null,
        definition: {
          name: 'run_code',
          description: '执行代码',
          method: null,
          path: null,
          risk_level: 'side_effect',
          parameters_schema: { type: 'object' },
        },
        arguments: {},
        auth: { type: 'none', location: null, key_name: null },
        credential: null,
        runtime: { transport: async () => response(200, '{}'), dnsLookup: publicDns },
      }),
    ).rejects.toBeInstanceOf(ToolExecutionError)
  })
})

describe('tool exposure budget', () => {
  it('accepts definitions within 64 items/32 KB/8000 tokens', () => {
    const defs = Array.from({ length: 3 }, (_, index) => definition({ name: `tool_${index}` }))
    const usage = assertToolDefinitionLimits(defs)
    expect(usage.count).toBe(3)
    expect(usage.bytes).toBeLessThan(32 * 1024)
    expect(usage.tokens).toBeLessThan(8000)
  })

  it('rejects too many definitions, oversized payload and excessive estimated tokens', () => {
    const many = Array.from({ length: 65 }, (_, index) => ({ name: `t${index}` }))
    expect(() => assertToolDefinitionLimits(many)).toThrow(/绑定的工具过多或定义过长/)
    try {
      assertToolDefinitionLimits(many)
    } catch (err) {
      expect(err).toMatchObject({ status: 400, code: 'TOOL_DEFINITION_LIMIT_EXCEEDED' })
    }
    const oversized = [definition({ description: 'x'.repeat(33_000) })]
    expect(measureToolDefinitions(oversized).bytes).toBeGreaterThan(32 * 1024)
    expect(() => assertToolDefinitionLimits(oversized)).toThrow(/绑定的工具过多或定义过长/)
    const manyTokens = Array.from({ length: 20 }, (_, index) =>
      definition({ name: `cjk_${index}`, description: '汉'.repeat(450) }),
    )
    expect(measureToolDefinitions(manyTokens).bytes).toBeLessThan(32 * 1024)
    expect(measureToolDefinitions(manyTokens).tokens).toBeGreaterThan(8000)
    expect(() => assertToolDefinitionLimits(manyTokens)).toThrow(/绑定的工具过多或定义过长/)
  })
})

describe('tool output helpers', () => {
  it('truncates on UTF-8 byte boundaries and normalizes summaries', () => {
    const result = truncateUtf8Bytes('你好世界', 7)
    expect(result).toEqual({ text: '你好', truncated: true })
    expect(truncateUtf8Bytes('abc', 3)).toEqual({ text: 'abc', truncated: false })
    expect(normalizeSummary('  a\n\n b  ', 3)).toBe('a b')
    expect(normalizeSummary('', 10)).toBe('')
  })
})
