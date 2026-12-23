import { readFileSync } from 'node:fs'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { createServer, type Server } from 'node:https'
import type { TLSSocket } from 'node:tls'
import { sandboxRunRequestSchema } from '@agentstudio/contracts'
import type { Logger } from 'pino'
import type { SandboxMetrics } from './metrics.js'
import {
  SandboxBusyError,
  SandboxInfrastructureError,
  type SandboxRunner,
} from './sandbox_runner.js'

const MAX_REQUEST_BYTES = 64 * 1024

export interface ToolRunnerServerOptions {
  host: string
  port: number
  caPath: string
  certPath: string
  keyPath: string
  clientCn: string
  runner: SandboxRunner
  metrics: SandboxMetrics
  logger: Logger
}

export function createToolRunnerServer(options: ToolRunnerServerOptions): Server {
  const tlsOptions = {
    key: readFileSync(options.keyPath),
    cert: readFileSync(options.certPath),
    ca: readFileSync(options.caPath),
    requestCert: true,
    rejectUnauthorized: true,
    minVersion: 'TLSv1.2' as const,
  }
  return createServer(tlsOptions, (req, res) => {
    void handleRequest(req, res, options).catch((error: unknown) => {
      options.logger.error({ err: error }, 'tool runner request failed')
      if (!res.headersSent) sendError(res, 500, 'SANDBOX_FAILED', '沙箱执行失败，请稍后重试')
      else res.end()
    })
  })
}

async function handleRequest(
  req: IncomingMessage,
  res: ServerResponse,
  options: ToolRunnerServerOptions,
) {
  res.setHeader('Cache-Control', 'no-store')
  res.setHeader('X-Content-Type-Options', 'nosniff')
  const peer = (req.socket as TLSSocket).getPeerCertificate()
  const subjectCn =
    peer && typeof peer.subject === 'object' && peer.subject ? peer.subject.CN : undefined
  if (subjectCn !== options.clientCn) {
    sendError(res, 403, 'FORBIDDEN', '客户端证书不受信任')
    return
  }
  const url = new URL(req.url ?? '/', `https://${options.host}:${options.port}`)
  if (req.method === 'GET' && url.pathname === '/health/live') {
    sendJson(res, 200, { status: 'ok' })
    return
  }
  if (req.method === 'GET' && url.pathname === '/health/ready') {
    const checks = await options.runner.checkRuntime()
    const ready = checks.runsc && checks.rootfs
    sendJson(res, ready ? 200 : 503, { status: ready ? 'ok' : 'error', checks })
    return
  }
  if (req.method === 'GET' && url.pathname === '/metrics') {
    res.writeHead(200, { 'Content-Type': 'text/plain; version=0.0.4; charset=utf-8' })
    res.end(options.metrics.renderPrometheus())
    return
  }
  if (req.method === 'POST' && url.pathname === '/v1/execute') {
    const body = await readBody(req)
    if (body === null) {
      sendError(res, 413, 'SANDBOX_INVALID_REQUEST', '请求体过大')
      return
    }
    let parsedJson: unknown
    try {
      parsedJson = JSON.parse(body.toString('utf8'))
    } catch {
      sendError(res, 400, 'SANDBOX_INVALID_REQUEST', '请求格式不正确')
      return
    }
    const parsed = sandboxRunRequestSchema.safeParse(parsedJson)
    if (!parsed.success) {
      sendError(res, 400, 'SANDBOX_INVALID_REQUEST', '请求格式不正确')
      return
    }
    try {
      const result = await options.runner.run(parsed.data)
      sendJson(res, 200, result)
    } catch (error) {
      if (error instanceof SandboxBusyError) {
        options.logger.warn(
          { event: 'sandbox.run.rejected', task_id: parsed.data.task_id, reason: 'busy' },
          'sandbox concurrency limit reached',
        )
        sendError(res, 429, 'SANDBOX_BUSY', '沙箱当前繁忙，请稍后重试')
        return
      }
      if (error instanceof SandboxInfrastructureError) {
        options.logger.error(
          { event: 'sandbox.run.error', task_id: parsed.data.task_id, error: error.message },
          'sandbox infrastructure error',
        )
        sendError(res, 503, 'SANDBOX_FAILED', '沙箱执行失败，请稍后重试')
        return
      }
      options.logger.error(
        { event: 'sandbox.run.error', task_id: parsed.data.task_id },
        'sandbox run failed',
      )
      sendError(res, 500, 'SANDBOX_FAILED', '沙箱执行失败，请稍后重试')
    }
    return
  }
  sendError(res, 404, 'NOT_FOUND', '接口不存在')
}

function readBody(req: IncomingMessage): Promise<Buffer | null> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    let total = 0
    let tooLarge = false
    req.on('data', (chunk: Buffer | string) => {
      if (tooLarge) return
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
      total += buf.length
      if (total > MAX_REQUEST_BYTES) {
        tooLarge = true
        chunks.length = 0
        return
      }
      chunks.push(buf)
    })
    req.on('error', reject)
    req.on('end', () => resolve(tooLarge ? null : Buffer.concat(chunks)))
  })
}

function sendJson(res: ServerResponse, status: number, payload: unknown): void {
  const body = JSON.stringify(payload)
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
  })
  res.end(body)
}

function sendError(res: ServerResponse, status: number, code: string, message: string): void {
  sendJson(res, status, { error: { code, message } })
}
