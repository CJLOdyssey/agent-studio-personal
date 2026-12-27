#!/usr/bin/env node
/**
 * Performance-baseline API harness. Runs the real compiled API with real PostgreSQL,
 * Redis, Vault, MinIO and the real ECS gVisor tool-runner. Only the external model
 * provider and the external HTTP/MCP contract endpoint are local deterministic mock
 * servers, which is explicitly permitted for load tests (never for production paths).
 */
import http from 'node:http'
import { createApp } from '../apps/api/dist/main.js'
import { OpenAICompatibleAdapter } from '../apps/api/dist/models/provider_adapter.js'
import { createLogger, OutboundRequestError } from '../packages/platform/dist/index.js'

const API_PORT = Number(process.env.PERF_API_PORT ?? 18082)
const MODEL_PORT = Number(process.env.PERF_MODEL_PORT ?? 19101)
const TOOL_PORT = Number(process.env.PERF_TOOL_PORT ?? 19102)
const EMBED_DIM = 256

function json(res, status, body, headers = {}) {
  res.writeHead(status, { 'content-type': 'application/json', ...headers })
  res.end(JSON.stringify(body))
}

function readBody(req) {
  return new Promise((resolve) => {
    const chunks = []
    req.on('data', (chunk) => chunks.push(Buffer.from(chunk)))
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
  })
}

const modelServer = http.createServer(async (req, res) => {
  const bodyText = await readBody(req)
  let body = {}
  try {
    body = bodyText ? JSON.parse(bodyText) : {}
  } catch {
    body = {}
  }
  const path = (req.url ?? '').split('?')[0]
  if (path.endsWith('/embeddings')) {
    const input = Array.isArray(body.input) ? body.input : [String(body.input ?? '')]
    json(res, 200, {
      object: 'list',
      model: String(body.model ?? 'perf-embed'),
      data: input.map((_, index) => ({
        object: 'embedding',
        index,
        embedding: A256_VECTOR,
      })),
      usage: { prompt_tokens: input.length * 32, total_tokens: input.length * 32 },
    })
    return
  }
  if (path.endsWith('/chat/completions')) {
    if (body.stream === false) {
      json(res, 200, {
        id: 'chatcmpl-perf',
        object: 'chat.completion',
        model: String(body.model ?? 'perf-chat'),
        choices: [
          { index: 0, message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' },
        ],
        usage: { prompt_tokens: 20, completion_tokens: 2, total_tokens: 22 },
      })
      return
    }
    res.writeHead(200, {
      'content-type': 'text/event-stream',
      'cache-control': 'no-cache',
      connection: 'keep-alive',
    })
    const modelKey = String(body.model ?? '')
    const messages = Array.isArray(body.messages) ? body.messages : []
    const tools = Array.isArray(body.tools) ? body.tools : []
    const hasToolResult = messages.some((m) => m?.role === 'tool')
    const send = (payload) => res.write(`data: ${JSON.stringify(payload)}\n\n`)
    const base = { id: 'chatcmpl-perf', object: 'chat.completion.chunk', model: modelKey }
    if (modelKey.includes('tool') && tools.length > 0 && !hasToolResult) {
      const name = tools[0]?.function?.name ?? 'write_item'
      setTimeout(() => {
        send({
          ...base,
          choices: [
            {
              index: 0,
              delta: {
                role: 'assistant',
                tool_calls: [
                  {
                    index: 0,
                    id: 'call_perf',
                    type: 'function',
                    function: { name, arguments: '{"name":"perf-write"}' },
                  },
                ],
              },
            },
          ],
        })
        send({ ...base, choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] })
        res.write('data: [DONE]\n\n')
        res.end()
      }, 200)
      return
    }
    const tokenCount = modelKey.includes('tool') ? 2 : 40
    setTimeout(() => {
      send({ ...base, choices: [{ index: 0, delta: { role: 'assistant', content: '词' } }] })
      let sent = 1
      const timer = setInterval(() => {
        if (sent < tokenCount) {
          send({ ...base, choices: [{ index: 0, delta: { content: '词' } }] })
          sent += 1
          return
        }
        clearInterval(timer)
        send({
          ...base,
          choices: [],
          usage: {
            prompt_tokens: 20,
            completion_tokens: tokenCount,
            total_tokens: 20 + tokenCount,
          },
        })
        send({ ...base, choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })
        res.write('data: [DONE]\n\n')
        res.end()
      }, 50)
    }, 200)
    return
  }
  if (path.endsWith('/models')) {
    json(res, 200, { object: 'list', data: [{ id: 'perf-chat' }, { id: 'perf-embed' }] })
    return
  }
  json(res, 404, { error: 'not_found' })
})

const A256_VECTOR = Array.from(
  { length: EMBED_DIM },
  (_, i) => Math.round((0.01 + i * 0.0001) * 100000) / 100000,
)

const toolServer = http.createServer(async (req, res) => {
  const bodyText = await readBody(req)
  const path = (req.url ?? '').split('?')[0]
  if (path === '/mcp') {
    let message = {}
    try {
      message = JSON.parse(bodyText)
    } catch {
      message = {}
    }
    if (message.method === 'notifications/initialized' || message.id === undefined) {
      res.writeHead(202)
      res.end()
      return
    }
    if (message.method === 'initialize') {
      setTimeout(
        () =>
          json(
            res,
            200,
            {
              jsonrpc: '2.0',
              id: message.id,
              result: {
                protocolVersion: message.params?.protocolVersion ?? '2025-06-18',
                capabilities: { tools: { listChanged: false } },
                serverInfo: { name: 'Perf Local MCP', version: '1.0.0' },
              },
            },
            { 'mcp-session-id': 'perf-session' },
          ),
        200,
      )
      return
    }
    if (message.method === 'tools/list') {
      setTimeout(
        () =>
          json(res, 200, {
            jsonrpc: '2.0',
            id: message.id,
            result: {
              tools: [
                {
                  name: 'echo',
                  description: 'Echo text',
                  inputSchema: {
                    type: 'object',
                    properties: { text: { type: 'string' } },
                    required: ['text'],
                  },
                },
              ],
            },
          }),
        200,
      )
      return
    }
    json(res, 200, { jsonrpc: '2.0', id: message.id ?? 0, result: {} })
    return
  }
  if (path.startsWith('/api/')) {
    setTimeout(
      () => json(res, 200, { ok: true, path, echo: bodyText.slice(0, 100), delay_ms: 200 }),
      200,
    )
    return
  }
  json(res, 404, { ok: false })
})

function streamTransport(port) {
  return (rawUrl, options) =>
    new Promise((resolve, reject) => {
      const target = new URL(rawUrl)
      const headers = { ...options.headers, host: target.host }
      const bodyBuffer = options.body === undefined ? undefined : Buffer.from(options.body, 'utf8')
      if (bodyBuffer) headers['content-length'] = String(bodyBuffer.byteLength)
      let settled = false
      const req = http.request(
        {
          host: '127.0.0.1',
          port,
          method: options.method ?? 'GET',
          path: `${target.pathname}${target.search}`,
          headers,
          agent: false,
        },
        (res) => {
          settled = true
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            body: res,
            abort: () => req.destroy(),
          })
        },
      )
      const timer = setTimeout(() => req.destroy(new Error('outbound timeout')), 60_000)
      options.signal?.addEventListener('abort', () => req.destroy(new Error('aborted')))
      req.on('error', (err) => {
        clearTimeout(timer)
        if (!settled) reject(new OutboundRequestError('NETWORK', err.message))
      })
      req.on('response', () => clearTimeout(timer))
      if (bodyBuffer) req.write(bodyBuffer)
      req.end()
    })
}

function unaryTransport(port) {
  return (rawUrl, options) =>
    new Promise((resolve, reject) => {
      const target = new URL(rawUrl)
      const headers = { ...options.headers, host: target.host }
      const bodyBuffer = options.body === undefined ? undefined : Buffer.from(options.body, 'utf8')
      if (bodyBuffer) headers['content-length'] = String(bodyBuffer.byteLength)
      const req = http.request(
        {
          host: '127.0.0.1',
          port,
          method: options.method ?? 'GET',
          path: `${target.pathname}${target.search}`,
          headers,
          agent: false,
        },
        (res) => {
          const chunks = []
          res.on('data', (c) => chunks.push(Buffer.from(c)))
          res.on('end', () =>
            resolve({
              status: res.statusCode ?? 0,
              headers: res.headers,
              body: Buffer.concat(chunks),
            }),
          )
        },
      )
      const timer = setTimeout(() => req.destroy(new Error('outbound timeout')), 30_000)
      options.signal?.addEventListener('abort', () => req.destroy(new Error('aborted')))
      req.on('error', (err) => {
        clearTimeout(timer)
        reject(err)
      })
      req.on('response', () => clearTimeout(timer))
      if (bodyBuffer) req.write(bodyBuffer)
      req.end()
    })
}

const dnsLookup = async () => [{ address: '93.184.216.34', family: 4 }]
const toolTransport = (rawUrl, options) => {
  const target = new URL(rawUrl)
  return unaryTransport(TOOL_PORT)(
    `http://127.0.0.1:${TOOL_PORT}${target.pathname}${target.search}`,
    options,
  )
}
const logger = createLogger({
  service: 'agentstudio-api',
  env: 'test',
  level: process.env.PERF_DEBUG ? 'warn' : 'silent',
  destination: {
    write(chunk) {
      if (process.env.PERF_DEBUG) process.stderr.write(chunk)
    },
  },
})

await new Promise((r) => modelServer.listen(MODEL_PORT, '127.0.0.1', r))
await new Promise((r) => toolServer.listen(TOOL_PORT, '127.0.0.1', r))

const runtime = await createApp({
  logger,
  chat: {
    adapter: new OpenAICompatibleAdapter(undefined, streamTransport(MODEL_PORT)),
    streamTimeouts: { connectMs: 3000, firstTokenMs: 30000, idleMs: 15000, totalMs: 120000 },
    retryDelayMs: 300,
    heartbeatMs: 15000,
  },
  tools: { transport: toolTransport, dnsLookup, timeoutMs: 10_000 },
  mcp: { transport: streamTransport(TOOL_PORT), dnsLookup, timeoutMs: 10_000 },
  kb: { embeddingTransport: unaryTransport(MODEL_PORT) },
})
await runtime.app.listen(API_PORT, '127.0.0.1')
console.log(
  JSON.stringify({
    service: 'perf-harness',
    api_port: API_PORT,
    model_port: MODEL_PORT,
    tool_port: TOOL_PORT,
  }),
)

const shutdown = () => {
  Promise.resolve(runtime.close()).finally(() => process.exit(0))
}
process.on('SIGINT', shutdown)
process.on('SIGTERM', shutdown)
