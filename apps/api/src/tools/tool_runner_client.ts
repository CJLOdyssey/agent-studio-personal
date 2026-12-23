import { readFileSync } from 'node:fs'
import { Agent, request as httpsRequest } from 'node:https'
import {
  sandboxRunResultSchema,
  toolRunnerHealthSchema,
  type SandboxRunRequest,
  type SandboxRunResult,
  type ToolRunnerHealth,
} from '@agentstudio/contracts'
import type { AppConfig } from '@agentstudio/platform'

const MAX_RESPONSE_BYTES = 256 * 1024

export type ToolRunnerClientErrorCode = 'SANDBOX_TIMEOUT' | 'SANDBOX_FAILED'

export class ToolRunnerClientError extends Error {
  constructor(
    readonly code: ToolRunnerClientErrorCode,
    message: string,
  ) {
    super(message)
    this.name = 'ToolRunnerClientError'
  }
}

export interface SandboxExecutionClient {
  run(request: SandboxRunRequest): Promise<SandboxRunResult>
  health(): Promise<ToolRunnerHealth>
  close?: () => void
}

export interface ToolRunnerClientOptions {
  baseUrl: string
  caPath: string
  certPath: string
  keyPath: string
  timeoutMs: number
}

export class ToolRunnerClient implements SandboxExecutionClient {
  private readonly baseUrl: URL
  private readonly agent: Agent
  private readonly timeoutMs: number

  constructor(options: ToolRunnerClientOptions) {
    let baseUrl: URL
    try {
      baseUrl = new URL(options.baseUrl)
    } catch {
      throw new Error('TOOL_RUNNER_URL 不是合法 URL')
    }
    if (baseUrl.protocol !== 'https:') {
      throw new Error('TOOL_RUNNER_URL 必须使用 HTTPS mTLS')
    }
    this.baseUrl = baseUrl
    this.timeoutMs = options.timeoutMs
    this.agent = new Agent({
      keepAlive: true,
      maxSockets: 4,
      minVersion: 'TLSv1.2',
      ca: readFileSync(options.caPath),
      cert: readFileSync(options.certPath),
      key: readFileSync(options.keyPath),
    })
  }

  close(): void {
    this.agent.destroy()
  }

  async health(): Promise<ToolRunnerHealth> {
    const response = await this.send('GET', '/health/ready', undefined)
    if (response.statusCode === 200 || response.statusCode === 503) {
      const parsed = toolRunnerHealthSchema.safeParse(safeParseJson(response.body))
      if (parsed.success) return parsed.data
    }
    throw new ToolRunnerClientError('SANDBOX_FAILED', '沙箱运行时尚未就绪，请稍后重试')
  }

  async run(requestBody: SandboxRunRequest): Promise<SandboxRunResult> {
    const response = await this.send('POST', '/v1/execute', JSON.stringify(requestBody))
    if (response.statusCode !== 200) {
      throw mapRunnerErrorStatus(response.statusCode, response.body)
    }
    const parsed = sandboxRunResultSchema.safeParse(safeParseJson(response.body))
    if (!parsed.success) {
      throw new ToolRunnerClientError('SANDBOX_FAILED', '沙箱返回了无法识别的结果')
    }
    return parsed.data
  }

  private async send(
    method: 'GET' | 'POST',
    path: string,
    body: string | undefined,
  ): Promise<{ statusCode: number; body: Buffer }> {
    const url = new URL(path, this.baseUrl)
    return new Promise((resolve, reject) => {
      let settled = false
      const finish = (
        error: ToolRunnerClientError | null,
        value?: { statusCode: number; body: Buffer },
      ) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        if (error) reject(error)
        else resolve(value!)
      }
      const req = httpsRequest(
        url,
        {
          method,
          agent: this.agent,
          headers: {
            Accept: 'application/json',
            ...(body === undefined
              ? {}
              : {
                  'Content-Type': 'application/json; charset=utf-8',
                  'Content-Length': Buffer.byteLength(body),
                }),
          },
        },
        (res) => {
          const chunks: Buffer[] = []
          let total = 0
          let overflow = false
          res.on('data', (chunk: Buffer | string) => {
            const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
            total += buf.length
            if (total > MAX_RESPONSE_BYTES) {
              overflow = true
              res.destroy()
              return
            }
            chunks.push(buf)
          })
          res.on('end', () => {
            if (overflow) {
              finish(new ToolRunnerClientError('SANDBOX_FAILED', '沙箱响应超过上限'))
              return
            }
            finish(null, {
              statusCode: res.statusCode ?? 0,
              body: Buffer.concat(chunks),
            })
          })
          res.on('error', () => {
            finish(new ToolRunnerClientError('SANDBOX_FAILED', '沙箱服务连接中断'))
          })
        },
      )
      const timer = setTimeout(() => {
        req.destroy(new ToolRunnerClientError('SANDBOX_TIMEOUT', '代码运行超时（60 秒），已终止'))
      }, this.timeoutMs)
      req.on('error', (error) => {
        if (error instanceof ToolRunnerClientError) finish(error)
        else finish(new ToolRunnerClientError('SANDBOX_FAILED', '沙箱服务不可用，请稍后重试'))
      })
      if (body !== undefined) req.write(body)
      req.end()
    })
  }
}

function mapRunnerErrorStatus(statusCode: number, body: Buffer): ToolRunnerClientError {
  const parsed = safeParseJson(body) as { error?: { code?: unknown } } | null
  const code =
    parsed && parsed.error && typeof parsed.error.code === 'string' ? parsed.error.code : ''
  if (statusCode === 429 || code === 'SANDBOX_BUSY') {
    return new ToolRunnerClientError('SANDBOX_FAILED', '沙箱当前繁忙，请稍后重试')
  }
  if (statusCode === 400 || code === 'SANDBOX_INVALID_REQUEST') {
    return new ToolRunnerClientError('SANDBOX_FAILED', '沙箱请求无效，请检查代码与语言')
  }
  return new ToolRunnerClientError('SANDBOX_FAILED', '沙箱执行失败，请稍后重试')
}

function safeParseJson(body: Buffer): unknown {
  try {
    return JSON.parse(body.toString('utf8'))
  } catch {
    return null
  }
}

export function createToolRunnerClient(
  config: Pick<
    AppConfig,
    | 'TOOL_RUNNER_URL'
    | 'TOOL_RUNNER_MTLS_CA_PATH'
    | 'TOOL_RUNNER_MTLS_CERT_PATH'
    | 'TOOL_RUNNER_MTLS_KEY_PATH'
    | 'TOOL_RUNNER_TIMEOUT_MS'
  >,
): ToolRunnerClient | undefined {
  if (!config.TOOL_RUNNER_URL) return undefined
  if (
    !config.TOOL_RUNNER_MTLS_CA_PATH ||
    !config.TOOL_RUNNER_MTLS_CERT_PATH ||
    !config.TOOL_RUNNER_MTLS_KEY_PATH
  ) {
    throw new Error('TOOL_RUNNER_URL 已配置，但缺少 mTLS CA/证书/私钥路径')
  }
  return new ToolRunnerClient({
    baseUrl: config.TOOL_RUNNER_URL,
    caPath: config.TOOL_RUNNER_MTLS_CA_PATH,
    certPath: config.TOOL_RUNNER_MTLS_CERT_PATH,
    keyPath: config.TOOL_RUNNER_MTLS_KEY_PATH,
    timeoutMs: config.TOOL_RUNNER_TIMEOUT_MS,
  })
}
