import { describe, expect, it } from 'vitest'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import {
  OpenAICompatibleAdapter,
  type ChatStreamChunk,
  type HttpTransport,
  type ProviderConnection,
} from './provider_adapter.js'
import { OutboundRequestError, type SafeHttpResponse } from './outbound_url.js'

const CONNECTION: ProviderConnection = {
  baseUrl: 'https://api.deepseek.com/v1',
  apiKey: 'sk-nonstream-secret-1234567890',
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

function localTransport(port: number): HttpTransport {
  return (url, options) =>
    new Promise<SafeHttpResponse>((resolve, reject) => {
      const target = new URL(url)
      const req = http.request(
        {
          host: '127.0.0.1',
          port,
          method: options.method,
          path: `${target.pathname}${target.search}`,
          headers: options.headers,
        },
        (res) => {
          const chunks: Buffer[] = []
          res.on('data', (chunk: Buffer | string) => {
            chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk)
          })
          res.on('end', () => {
            resolve({
              status: res.statusCode ?? 0,
              headers: res.headers,
              body: Buffer.concat(chunks),
            })
          })
        },
      )
      req.on('error', (err: Error) => reject(new OutboundRequestError('NETWORK', err.message)))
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
  handler: (body: string, res: http.ServerResponse) => void,
): Promise<{ server: http.Server; port: number; bodies: string[] }> {
  const bodies: string[] = []
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = []
    req.on('data', (chunk: Buffer | string) => {
      chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk)
    })
    req.on('end', () => {
      const body = Buffer.concat(chunks).toString('utf8')
      bodies.push(body)
      handler(body, res)
    })
  })
  const port = await listen(server)
  return { server, port, bodies }
}

function json(res: http.ServerResponse, status: number, payload: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json' })
  res.end(JSON.stringify(payload))
}

describe('非流式模型回退路径', () => {
  it('stream=false 时发一次性补全并按文本/结束/用量产出 chunks', async () => {
    const { server, port, bodies } = await startServer((_body, res) => {
      json(res, 200, {
        choices: [
          {
            message: { role: 'assistant', content: '整段回复' },
            finish_reason: 'stop',
          },
        ],
        usage: { prompt_tokens: 12, completion_tokens: 4, total_tokens: 16 },
      })
    })
    try {
      const adapter = new OpenAICompatibleAdapter(localTransport(port))
      const chunks = await collect(
        adapter.chatStream(
          CONNECTION,
          { model_key: 'deepseek-flash', messages: [{ role: 'user', content: '你好' }] },
          { stream: false, timeouts: { totalMs: 5000 } },
        ),
      )
      expect(JSON.parse(bodies[0] ?? '{}')).toMatchObject({ stream: false })
      expect(chunks).toEqual([
        { type: 'text_delta', text: '整段回复' },
        { type: 'finish_reason', finish_reason: 'stop' },
        { type: 'usage', input_tokens: 12, output_tokens: 4 },
      ])
    } finally {
      await close(server)
    }
  })

  it('工具调用整段返回时拆成递增 index 的 tool_call_delta 并推断结束原因', async () => {
    const { server, port } = await startServer((_body, res) => {
      json(res, 200, {
        choices: [
          {
            message: {
              role: 'assistant',
              content: '',
              tool_calls: [
                {
                  id: 'call_1',
                  type: 'function',
                  function: { name: 'search_kb', arguments: '{"q":"a"}' },
                },
                {
                  id: 'call_2',
                  type: 'function',
                  function: { name: 'list_files', arguments: '{}' },
                },
              ],
            },
            finish_reason: null,
          },
        ],
      })
    })
    try {
      const adapter = new OpenAICompatibleAdapter(localTransport(port))
      const chunks = await collect(
        adapter.chatStream(
          CONNECTION,
          { model_key: 'deepseek-flash', messages: [{ role: 'user', content: 'ping' }] },
          { stream: false, timeouts: { totalMs: 5000 } },
        ),
      )
      expect(chunks).toEqual([
        {
          type: 'tool_call_delta',
          index: 0,
          id: 'call_1',
          name: 'search_kb',
          arguments: '{"q":"a"}',
        },
        { type: 'tool_call_delta', index: 1, id: 'call_2', name: 'list_files', arguments: '{}' },
        { type: 'finish_reason', finish_reason: 'tool_calls' },
      ])
    } finally {
      await close(server)
    }
  })

  it('非流式错误 payload 映射为带错误码的适配器异常', async () => {
    const { server, port } = await startServer((_body, res) => {
      json(res, 200, { error: { code: 'content_policy_violation', message: 'blocked' } })
    })
    try {
      const adapter = new OpenAICompatibleAdapter(localTransport(port))
      await expect(
        collect(
          adapter.chatStream(
            CONNECTION,
            { model_key: 'deepseek-flash', messages: [{ role: 'user', content: 'x' }] },
            { stream: false, timeouts: { totalMs: 5000 } },
          ),
        ),
      ).rejects.toMatchObject({ name: 'ProviderAdapterError', code: 'CONTENT_POLICY_BLOCKED' })
    } finally {
      await close(server)
    }
  })

  // 默认（不传 stream）仍走流式：由 provider_adapter_stream.test.ts 覆盖。
})
