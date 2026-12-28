import { describe, expect, it } from 'vitest'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import {
  OpenAICompatibleAdapter,
  ProviderAdapterError,
  adapterErrorMessage,
  type ChatStreamChunk,
  type ProviderConnection,
} from './provider_adapter.js'
import {
  OutboundRequestError,
  OutboundUrlError,
  safeHttpRequestStream,
  type OutboundStreamResponse,
  type OutboundStreamTransport,
} from './outbound_url.js'

const SECRET = 'sk-stream-contract-secret-1234567890'
const CONNECTION: ProviderConnection = {
  baseUrl: 'https://api.deepseek.com/v1',
  apiKey: SECRET,
}

function listen(server: http.Server): Promise<number> {
  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => resolve((server.address() as AddressInfo).port))
  })
}

function close(server: http.Server): Promise<void> {
  return new Promise((resolve) => server.close(() => resolve()))
}

function localStreamTransport(port: number): OutboundStreamTransport {
  return (url, options) =>
    new Promise<OutboundStreamResponse>((resolve, reject) => {
      const target = new URL(url)
      let responseRef: http.IncomingMessage | null = null
      let settled = false
      const req = http.request(
        {
          host: '127.0.0.1',
          port,
          method: options.method,
          path: `${target.pathname}${target.search}`,
          headers: options.headers,
        },
        (res) => {
          responseRef = res
          settled = true
          const body = (async function* iterate(): AsyncGenerator<Buffer> {
            try {
              for await (const chunk of res) {
                yield Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
              }
            } catch (err) {
              if (err instanceof Error) {
                throw new OutboundRequestError('ABORTED', 'aborted during stream')
              }
              throw err
            }
          })()
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            body,
            abort: () => {
              res.destroy()
              req.destroy()
            },
          })
        },
      )
      req.on('error', (err) => {
        if (settled) return
        settled = true
        reject(new OutboundRequestError('NETWORK', err.message))
      })
      if (options.signal) {
        const onAbort = () => {
          req.destroy()
          responseRef?.destroy()
          if (!settled) {
            settled = true
            reject(new OutboundRequestError('ABORTED', 'aborted'))
          }
        }
        if (options.signal.aborted) onAbort()
        else options.signal.addEventListener('abort', onAbort, { once: true })
      }
      if (options.body) req.write(options.body)
      req.end()
    })
}

async function collect(iterable: AsyncGenerator<ChatStreamChunk>): Promise<ChatStreamChunk[]> {
  const chunks: ChatStreamChunk[] = []
  for await (const chunk of iterable) chunks.push(chunk)
  return chunks
}

async function startServer(
  handler: (
    req: http.IncomingMessage,
    res: http.ServerResponse,
    body: string,
  ) => void | Promise<void>,
): Promise<{
  server: http.Server
  port: number
  requests: Array<{ method: string; url: string; headers: http.IncomingHttpHeaders; body: string }>
}> {
  const requests: Array<{
    method: string
    url: string
    headers: http.IncomingHttpHeaders
    body: string
  }> = []
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = []
    req.on('data', (chunk: Buffer | string) => {
      chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk)
    })
    req.on('end', () => {
      const body = Buffer.concat(chunks).toString('utf8')
      requests.push({ method: req.method ?? '', url: req.url ?? '', headers: req.headers, body })
      void handler(req, res, body)
    })
  })
  const port = await listen(server)
  return { server, port, requests }
}

describe('OpenAI-compatible streaming adapter (M2-05)', () => {
  it('parses chunk-split SSE events and emits text, reasoning, usage and finish chunks', async () => {
    const { server, port } = await startServer(async (_req, res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      const event1 = `data: ${JSON.stringify({
        choices: [{ delta: { reasoning_content: '内部思考' } }],
      })}\n\n`
      const event2 = `data: ${JSON.stringify({ choices: [{ delta: { content: '你好' } }] })}\n\n`
      const event3 = `data: ${JSON.stringify({ choices: [{ delta: { content: '，世界' } }] })}\n\n`
      const event4 = `data: ${JSON.stringify({
        choices: [{ delta: {}, finish_reason: 'stop' }],
      })}\n\n`
      const event5 = `data: ${JSON.stringify({
        choices: [],
        usage: { prompt_tokens: 17, completion_tokens: 5, total_tokens: 22 },
      })}\n\n`
      res.write(event1.slice(0, 13))
      res.write(event1.slice(13))
      res.write(event2)
      await new Promise((resolve) => setTimeout(resolve, 10))
      res.write(event3)
      res.write(event4)
      res.write(`data: ${event5.slice(6, 20)}`)
      res.write(event5.slice(20))
      res.end('data: [DONE]\n\n')
    })
    try {
      const adapter = new OpenAICompatibleAdapter(undefined, localStreamTransport(port))
      const chunks = await collect(
        adapter.chatStream(
          CONNECTION,
          {
            model_key: 'deepseek-flash',
            messages: [{ role: 'user', content: '你好' }],
          },
          { timeouts: { firstTokenMs: 2000, idleMs: 2000, totalMs: 5000 } },
        ),
      )
      expect(chunks).toEqual([
        { type: 'reasoning_delta', text: '内部思考' },
        { type: 'text_delta', text: '你好' },
        { type: 'text_delta', text: '，世界' },
        { type: 'finish_reason', finish_reason: 'stop' },
        { type: 'usage', input_tokens: 17, output_tokens: 5 },
      ])
    } finally {
      await close(server)
    }
  })

  it('sends OpenAI stream request with include_usage and the decrypted bearer token only upstream', async () => {
    const { server, port, requests } = await startServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      res.end(
        `data: ${JSON.stringify({ choices: [{ delta: { content: 'ok' }, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`,
      )
    })
    try {
      const adapter = new OpenAICompatibleAdapter(undefined, localStreamTransport(port))
      const chunks = await collect(
        adapter.chatStream(CONNECTION, {
          model_key: 'deepseek-flash',
          messages: [{ role: 'user', content: 'ping' }],
          max_tokens: 64,
        }),
      )
      expect(chunks.some((chunk) => chunk.type === 'text_delta' && chunk.text === 'ok')).toBe(true)
      expect(requests).toHaveLength(1)
      const request = requests[0]!
      expect(request.url).toBe('/v1/chat/completions')
      expect(request.headers.authorization).toBe(`Bearer ${SECRET}`)
      const body = JSON.parse(request.body) as Record<string, unknown>
      expect(body).toMatchObject({
        model: 'deepseek-flash',
        stream: true,
        stream_options: { include_usage: true },
        max_tokens: 64,
      })
    } finally {
      await close(server)
    }
  })

  it('maps HTTP 401, 429 and 5xx statuses with Retry-After', async () => {
    const scenarios: Array<{
      status: number
      headers?: Record<string, string>
      code: string
      message: string
    }> = [
      { status: 401, code: 'PROVIDER_AUTH_FAILED', message: '供应商鉴权失败' },
      {
        status: 429,
        headers: { 'retry-after': '7' },
        code: 'PROVIDER_RATE_LIMITED',
        message: '供应商请求过于频繁',
      },
      { status: 503, code: 'PROVIDER_UNAVAILABLE', message: '供应商服务暂不可用' },
      { status: 504, code: 'PROVIDER_TIMEOUT', message: '供应商响应超时' },
    ]
    for (const scenario of scenarios) {
      const { server, port } = await startServer((_req, res) => {
        res.writeHead(scenario.status, {
          'content-type': 'application/json',
          ...scenario.headers,
        })
        res.end('{}')
      })
      try {
        const adapter = new OpenAICompatibleAdapter(undefined, localStreamTransport(port))
        let caught: unknown
        try {
          await collect(
            adapter.chatStream(CONNECTION, {
              model_key: 'deepseek-flash',
              messages: [{ role: 'user', content: 'x' }],
            }),
          )
        } catch (err) {
          caught = err
        }
        expect(caught).toBeInstanceOf(ProviderAdapterError)
        const error = caught as ProviderAdapterError
        expect(error.code).toBe(scenario.code)
        expect(adapterErrorMessage(error)).toContain(scenario.message)
        if (scenario.status === 429) expect(error.retryAfterSeconds).toBe(7)
      } finally {
        await close(server)
      }
    }
  })

  it('maps SSE error payloads to provider codes', async () => {
    const payloads: Array<[unknown, string]> = [
      [{ code: 'rate_limit_exceeded', message: 'Rate limit reached' }, 'PROVIDER_RATE_LIMITED'],
      [{ code: 'invalid_api_key', message: 'Incorrect API key' }, 'PROVIDER_AUTH_FAILED'],
      [{ type: 'timeout', message: 'request timed out' }, 'PROVIDER_TIMEOUT'],
      [{ code: 'content_filter', message: 'content policy blocked' }, 'CONTENT_POLICY_BLOCKED'],
      [{ code: 'server_error', message: 'internal failure' }, 'PROVIDER_UNAVAILABLE'],
    ]
    for (const [payload, code] of payloads) {
      const { server, port } = await startServer((_req, res) => {
        res.writeHead(200, { 'content-type': 'text/event-stream' })
        res.end(`data: ${JSON.stringify({ error: payload })}\n\n`)
      })
      try {
        const adapter = new OpenAICompatibleAdapter(undefined, localStreamTransport(port))
        await expect(
          collect(
            adapter.chatStream(CONNECTION, {
              model_key: 'deepseek-flash',
              messages: [{ role: 'user', content: 'x' }],
            }),
          ),
        ).rejects.toMatchObject({ code })
      } finally {
        await close(server)
      }
    }
  })

  it('times out when the first token does not arrive and aborts the upstream request', async () => {
    let closed = false
    const { server, port } = await startServer((req, res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      res.flushHeaders()
      req.on('close', () => {
        closed = true
      })
    })
    try {
      const adapter = new OpenAICompatibleAdapter(undefined, localStreamTransport(port))
      let caught: unknown
      try {
        await collect(
          adapter.chatStream(
            CONNECTION,
            { model_key: 'deepseek-flash', messages: [{ role: 'user', content: 'x' }] },
            { timeouts: { connectMs: 500, firstTokenMs: 40, idleMs: 40, totalMs: 500 } },
          ),
        )
      } catch (err) {
        caught = err
      }
      expect((caught as ProviderAdapterError).code).toBe('PROVIDER_TIMEOUT')
      await new Promise((resolve) => setTimeout(resolve, 30))
      expect(closed).toBe(true)
    } finally {
      await close(server)
    }
  })

  it('aborts promptly when the caller stops or disconnects after partial output', async () => {
    let closed = false
    const { server, port } = await startServer((req, res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: '部分' } }] })}\n\n`)
      const timer = setInterval(() => {
        if (!res.destroyed) {
          res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: '更多' } }] })}\n\n`)
        }
      }, 30)
      req.on('close', () => {
        closed = true
        clearInterval(timer)
      })
    })
    try {
      const adapter = new OpenAICompatibleAdapter(undefined, localStreamTransport(port))
      const controller = new AbortController()
      const iterator = adapter.chatStream(
        CONNECTION,
        { model_key: 'deepseek-flash', messages: [{ role: 'user', content: 'x' }] },
        {
          signal: controller.signal,
          timeouts: { firstTokenMs: 2000, idleMs: 2000, totalMs: 5000 },
        },
      )
      const first = await iterator.next()
      expect(first.value).toEqual({ type: 'text_delta', text: '部分' })
      controller.abort()
      const started = Date.now()
      await expect(iterator.next()).rejects.toBeInstanceOf(ProviderAdapterError)
      expect(Date.now() - started).toBeLessThan(500)
      await new Promise((resolve) => setTimeout(resolve, 30))
      expect(closed).toBe(true)
    } finally {
      await close(server)
    }
  })

  it('rejects non-SSE or invalid JSON stream bodies as provider unavailable', async () => {
    for (const body of ['<html>gateway error</html>', 'data: {not-json}\n\n']) {
      const { server, port } = await startServer((_req, res) => {
        res.writeHead(200, { 'content-type': 'text/event-stream' })
        res.end(body)
      })
      try {
        const adapter = new OpenAICompatibleAdapter(undefined, localStreamTransport(port))
        await expect(
          collect(
            adapter.chatStream(CONNECTION, {
              model_key: 'deepseek-flash',
              messages: [{ role: 'user', content: 'x' }],
            }),
          ),
        ).rejects.toMatchObject({ code: 'PROVIDER_UNAVAILABLE' })
      } finally {
        await close(server)
      }
    }
  })

  it('keeps SSRF validation on the production streaming transport', async () => {
    await expect(
      safeHttpRequestStream('https://127.0.0.1/v1/chat/completions', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: '{}',
      }),
    ).rejects.toBeInstanceOf(OutboundUrlError)
    await expect(
      safeHttpRequestStream('https://169.254.169.254/v1/chat/completions', {
        method: 'POST',
        body: '{}',
      }),
    ).rejects.toMatchObject({ reason: 'ip_literal' })
  })
})
