import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { PROVIDER_BY_VENDOR } from '@agentstudio/contracts'
import {
  OpenAICompatibleAdapter,
  ProviderAdapterError,
  adapterErrorMessage,
  type HttpTransport,
} from './provider_adapter.js'
import { OutboundRequestError, type SafeHttpResponse } from './outbound_url.js'

const SECRET = 'sk-contract-secret-1234567890abcdef'

interface RecordedRequest {
  method: string
  url: string
  headers: http.IncomingHttpHeaders
  body: string
}

type Responder = (
  req: http.IncomingMessage,
  body: string,
  res: http.ServerResponse,
) => void | Promise<void>

function jsonResponse(res: http.ServerResponse, status: number, payload: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json' })
  res.end(JSON.stringify(payload))
}

function listen(server: http.Server): Promise<number> {
  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      resolve((server.address() as AddressInfo).port)
    })
  })
}

function close(server: http.Server): Promise<void> {
  return new Promise((resolve) => server.close(() => resolve()))
}

/**
 * Test transport speaks real HTTP to the local contract server while keeping the adapter's
 * URL/header/body construction intact. Production uses the default safeHttpRequest transport.
 */
function localTransport(
  port: number,
  options: { timeoutCapMs?: number; rejectWith?: Error } = {},
): HttpTransport {
  return (url, requestOptions) =>
    new Promise<SafeHttpResponse>((resolve, reject) => {
      if (options.rejectWith) {
        reject(options.rejectWith)
        return
      }
      const target = new URL(url)
      const req = http.request(
        {
          host: '127.0.0.1',
          port,
          method: requestOptions.method,
          path: `${target.pathname}${target.search}`,
          headers: requestOptions.headers,
        },
        (res) => {
          const chunks: Buffer[] = []
          res.on('data', (chunk: Buffer | string) => {
            chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk)
          })
          res.on('end', () => {
            clearTimeout(timer)
            resolve({
              status: res.statusCode ?? 0,
              headers: res.headers,
              body: Buffer.concat(chunks),
            })
          })
        },
      )
      const timeoutMs = Math.min(requestOptions.timeoutMs ?? 10_000, options.timeoutCapMs ?? 10_000)
      const timer = setTimeout(() => {
        req.destroy()
        reject(new OutboundRequestError('TIMEOUT', 'contract test timeout'))
      }, timeoutMs)
      req.on('error', (err: Error) => {
        clearTimeout(timer)
        reject(err)
      })
      req.end(requestOptions.body)
    })
}

describe('M2-02 provider adapter contract tests (DeepSeek / 通义千问)', () => {
  let server: http.Server
  let port: number
  let requests: RecordedRequest[]
  let responder: Responder

  beforeEach(async () => {
    requests = []
    responder = (_req, _body, res) => jsonResponse(res, 404, { error: 'unexpected path' })
    server = http.createServer((req, res) => {
      const chunks: Buffer[] = []
      req.on('data', (chunk: Buffer | string) => {
        chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk)
      })
      req.on('end', () => {
        const body = Buffer.concat(chunks).toString('utf8')
        requests.push({
          method: req.method ?? '',
          url: req.url ?? '',
          headers: req.headers,
          body,
        })
        void Promise.resolve(responder(req, body, res)).catch(() => {
          res.writeHead(500)
          res.end()
        })
      })
    })
    port = await listen(server)
  })

  afterEach(async () => {
    await close(server)
  })

  it.each([
    ['deepseek', 'DeepSeek'],
    ['qwen', '通义千问（百炼兼容）'],
  ] as const)(
    '%s adapter verifies credentials, lists models and tests chat/embedding/rerank',
    async (vendorOption, displayName) => {
      const vendor = PROVIDER_BY_VENDOR[vendorOption]
      expect(vendor.display_name).toBe(displayName)
      expect(vendor.enabled).toBe(true)
      expect(vendor.adapter).toBe('openai_compatible')
      expect(vendor.default_base_url).toMatch(/^https:\/\//)
      const baseUrl = vendor.default_base_url!
      const basePath = new URL(baseUrl).pathname.replace(/\/+$/, '')
      const adapter = new OpenAICompatibleAdapter(localTransport(port))
      const connection = { baseUrl, apiKey: SECRET }

      responder = (req, body, res) => {
        if (req.url === `${basePath}/models`) {
          jsonResponse(res, 200, {
            data: [
              { id: 'chat-model' },
              { id: 'text-embedding-v3' },
              { id: 'bge-reranker-v2' },
              { id: '' },
              { nope: true },
            ],
          })
          return
        }
        if (req.url === `${basePath}/chat/completions`) {
          expect(JSON.parse(body)).toMatchObject({
            model: 'chat-model',
            max_tokens: 1,
            stream: false,
            messages: [{ role: 'user', content: 'ping' }],
          })
          jsonResponse(res, 200, { choices: [{ message: { content: 'pong' } }] })
          return
        }
        if (req.url === `${basePath}/embeddings`) {
          expect(JSON.parse(body)).toEqual({ model: 'text-embedding-v3', input: 'ping' })
          jsonResponse(res, 200, { data: [{ embedding: [0.1, 0.2, 0.3] }] })
          return
        }
        if (req.url === `${basePath}/rerank`) {
          expect(JSON.parse(body)).toMatchObject({
            model: 'bge-reranker-v2',
            query: 'ping',
            documents: ['ping'],
            top_n: 1,
          })
          jsonResponse(res, 200, { results: [{ index: 0, score: 0.9 }] })
          return
        }
        jsonResponse(res, 404, { error: 'not found' })
      }

      await adapter.verifyCredential(connection)
      const verifyRequest = requests.at(-1)!
      expect(verifyRequest.method).toBe('GET')
      expect(verifyRequest.url).toBe(`${basePath}/models`)
      expect(verifyRequest.headers.authorization).toBe(`Bearer ${SECRET}`)
      expect(verifyRequest.headers.accept).toBe('application/json')
      expect(verifyRequest.url).not.toContain(SECRET)
      expect(verifyRequest.body).not.toContain(SECRET)

      const models = await adapter.listRemoteModels(connection)
      expect(models).toEqual([
        {
          model_key: 'chat-model',
          display_name: 'chat-model',
          suggested_type: 'chat',
          embedding_dim: null,
        },
        {
          model_key: 'text-embedding-v3',
          display_name: 'text-embedding-v3',
          suggested_type: 'embedding',
          embedding_dim: null,
        },
        {
          model_key: 'bge-reranker-v2',
          display_name: 'bge-reranker-v2',
          suggested_type: 'rerank',
          embedding_dim: null,
        },
      ])

      await adapter.testModel(connection, {
        model_key: 'chat-model',
        type: 'chat',
        embedding_dim: null,
        capabilities: {},
      })
      await adapter.testModel(connection, {
        model_key: 'text-embedding-v3',
        type: 'embedding',
        embedding_dim: 3,
        capabilities: {},
      })
      await expect(
        adapter.testModel(connection, {
          model_key: 'text-embedding-v3',
          type: 'embedding',
          embedding_dim: 4,
          capabilities: {},
        }),
      ).rejects.toMatchObject({ code: 'EMBEDDING_DIM_MISMATCH' })
      await adapter.testModel(connection, {
        model_key: 'bge-reranker-v2',
        type: 'rerank',
        embedding_dim: null,
        capabilities: {},
      })
      expect(requests).toHaveLength(6)
      expect(requests.every((item) => !item.url.includes(SECRET))).toBe(true)
      expect(requests.every((item) => item.headers.authorization === `Bearer ${SECRET}`)).toBe(true)
      expect(requests.every((item) => !item.body.includes(SECRET))).toBe(true)
    },
  )

  it.each([
    [401, 'PROVIDER_AUTH_FAILED'],
    [403, 'PROVIDER_AUTH_FAILED'],
    [429, 'PROVIDER_RATE_LIMITED'],
    [408, 'PROVIDER_TIMEOUT'],
    [504, 'PROVIDER_TIMEOUT'],
    [400, 'VALIDATION_ERROR'],
    [422, 'VALIDATION_ERROR'],
    [404, 'MODEL_UNAVAILABLE'],
    [500, 'PROVIDER_UNAVAILABLE'],
    [502, 'PROVIDER_UNAVAILABLE'],
    [503, 'PROVIDER_UNAVAILABLE'],
  ] as const)('maps HTTP %i to %s without leaking credentials', async (status, code) => {
    responder = (_req, _body, res) => {
      res.writeHead(status, {
        'content-type': 'application/json',
        ...(status === 429 ? { 'retry-after': '7' } : {}),
      })
      res.end(JSON.stringify({ error: { message: `upstream echoed ${SECRET}` } }))
    }
    const adapter = new OpenAICompatibleAdapter(localTransport(port))
    let caught: unknown
    try {
      await adapter.verifyCredential({
        baseUrl: PROVIDER_BY_VENDOR.deepseek.default_base_url!,
        apiKey: SECRET,
      })
    } catch (err) {
      caught = err
    }
    expect(caught).toBeInstanceOf(ProviderAdapterError)
    const error = caught as ProviderAdapterError
    expect(error.code).toBe(code)
    expect(error.providerStatus).toBe(status)
    if (status === 429) expect(error.retryAfterSeconds).toBe(7)
    expect(error.message).not.toContain(SECRET)
    expect(adapterErrorMessage(error)).not.toContain(SECRET)
    expect(adapterErrorMessage(error)).not.toContain('upstream echoed')
  })

  it('maps malformed, empty and invalid provider responses to stable error codes', async () => {
    const adapter = new OpenAICompatibleAdapter(localTransport(port))
    const connection = {
      baseUrl: PROVIDER_BY_VENDOR.qwen.default_base_url!,
      apiKey: SECRET,
    }
    responder = (_req, _body, res) => {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end('not-json')
    }
    await expect(adapter.verifyCredential(connection)).rejects.toMatchObject({
      code: 'PROVIDER_UNAVAILABLE',
    })

    responder = (_req, _body, res) => jsonResponse(res, 200, { data: 'not-an-array' })
    await expect(adapter.listRemoteModels(connection)).rejects.toMatchObject({
      code: 'PROVIDER_UNAVAILABLE',
    })

    responder = (_req, _body, res) => jsonResponse(res, 200, { choices: [] })
    await expect(
      adapter.testModel(connection, {
        model_key: 'chat-model',
        type: 'chat',
        embedding_dim: null,
        capabilities: {},
      }),
    ).rejects.toMatchObject({ code: 'PROVIDER_UNAVAILABLE' })

    responder = (_req, _body, res) => jsonResponse(res, 200, { data: [{ embedding: ['bad', 1] }] })
    await expect(
      adapter.testModel(connection, {
        model_key: 'embedding-model',
        type: 'embedding',
        embedding_dim: 2,
        capabilities: {},
      }),
    ).rejects.toMatchObject({ code: 'PROVIDER_UNAVAILABLE' })

    responder = (_req, _body, res) => jsonResponse(res, 200, { results: 'bad' })
    await expect(
      adapter.testModel(connection, {
        model_key: 'rerank-model',
        type: 'rerank',
        embedding_dim: null,
        capabilities: {},
      }),
    ).rejects.toMatchObject({ code: 'PROVIDER_UNAVAILABLE' })
  })

  it('maps transport timeouts, TLS and network failures to AC-11 error codes', async () => {
    const connection = {
      baseUrl: PROVIDER_BY_VENDOR.deepseek.default_base_url!,
      apiKey: SECRET,
    }
    const timeoutAdapter = new OpenAICompatibleAdapter(localTransport(port, { timeoutCapMs: 30 }))
    responder = () => {
      // never respond; the transport timeout must fire
    }
    await expect(timeoutAdapter.verifyCredential(connection)).rejects.toMatchObject({
      code: 'PROVIDER_TIMEOUT',
    })

    const adapters: Array<[Error, string]> = [
      [new OutboundRequestError('TLS', 'upstream TLS verification failed'), 'PROVIDER_UNAVAILABLE'],
      [new OutboundRequestError('NETWORK', 'upstream network error'), 'PROVIDER_UNAVAILABLE'],
      [new Error('socket hang up'), 'PROVIDER_UNAVAILABLE'],
    ]
    for (const [error, code] of adapters) {
      const adapter = new OpenAICompatibleAdapter(localTransport(port, { rejectWith: error }))
      await expect(adapter.verifyCredential(connection)).rejects.toMatchObject({ code })
    }
  })

  it('parses Retry-After HTTP-date values for rate limits', async () => {
    responder = (_req, _body, res) => {
      res.writeHead(429, {
        'content-type': 'application/json',
        'retry-after': new Date(Date.now() + 5_000).toUTCString(),
      })
      res.end('{}')
    }
    const adapter = new OpenAICompatibleAdapter(localTransport(port))
    let caught: unknown
    try {
      await adapter.verifyCredential({
        baseUrl: PROVIDER_BY_VENDOR.deepseek.default_base_url!,
        apiKey: SECRET,
      })
    } catch (err) {
      caught = err
    }
    const error = caught as ProviderAdapterError
    expect(error.code).toBe('PROVIDER_RATE_LIMITED')
    expect(error.retryAfterSeconds).toBeGreaterThanOrEqual(3)
    expect(error.retryAfterSeconds).toBeLessThanOrEqual(6)
  })
})
