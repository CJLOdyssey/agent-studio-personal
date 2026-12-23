import { existsSync, readFileSync } from 'node:fs'
import https from 'node:https'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { SandboxRunRequest } from '@agentstudio/contracts'
import { ToolRunnerClient } from './tool_runner_client.js'

const baseUrl = process.env.TOOL_RUNNER_URL ?? ''
const caPath = process.env.TOOL_RUNNER_MTLS_CA_PATH ?? ''
const certPath = process.env.TOOL_RUNNER_MTLS_CERT_PATH ?? ''
const keyPath = process.env.TOOL_RUNNER_MTLS_KEY_PATH ?? ''
const enabled =
  process.env.RUN_INTEGRATION === '1' &&
  process.env.TOOL_RUNNER_E2E === '1' &&
  Boolean(baseUrl && caPath && certPath && keyPath)
const certDir = caPath ? path.dirname(caPath) : ''
const wrongCertPath =
  process.env.TOOL_RUNNER_WRONG_CLIENT_CERT_PATH ??
  (certDir ? path.join(certDir, 'wrong-client.pem') : '')
const wrongKeyPath =
  process.env.TOOL_RUNNER_WRONG_CLIENT_KEY_PATH ??
  (certDir ? path.join(certDir, 'wrong-client.key') : '')
const hasWrongClientCert =
  enabled &&
  Boolean(wrongCertPath && wrongKeyPath && existsSync(wrongCertPath) && existsSync(wrongKeyPath))
const expectMaxConcurrency = Number(process.env.TOOL_RUNNER_EXPECT_MAX_CONCURRENCY ?? '1')
const runFull = process.env.TOOL_RUNNER_E2E_FULL === '1'

interface RawResponse {
  statusCode: number
  headers: Record<string, string | string[] | undefined>
  body: string
}

interface RawRequestOptions {
  path: string
  method?: 'GET' | 'POST'
  body?: string
  useClientCert?: boolean
  clientCertPath?: string
  clientKeyPath?: string
  timeoutMs?: number
}

function rawRequest(options: RawRequestOptions): Promise<RawResponse> {
  const url = new URL(options.path, baseUrl)
  const useClientCert = options.useClientCert !== false
  const cert = useClientCert ? readFileSync(options.clientCertPath ?? certPath) : undefined
  const key = useClientCert ? readFileSync(options.clientKeyPath ?? keyPath) : undefined
  const body = options.body
  return new Promise((resolve, reject) => {
    const req = https.request(
      {
        hostname: url.hostname,
        port: url.port ? Number(url.port) : 443,
        path: `${url.pathname}${url.search}`,
        method: options.method ?? 'GET',
        ca: readFileSync(caPath),
        cert,
        key,
        rejectUnauthorized: true,
        minVersion: 'TLSv1.2',
        headers: body
          ? {
              Accept: 'application/json',
              'Content-Type': 'application/json; charset=utf-8',
              'Content-Length': Buffer.byteLength(body),
            }
          : { Accept: 'application/json' },
      },
      (res) => {
        const chunks: Buffer[] = []
        res.on('data', (chunk: Buffer | string) => {
          chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
        })
        res.on('end', () => {
          resolve({
            statusCode: res.statusCode ?? 0,
            headers: res.headers,
            body: Buffer.concat(chunks).toString('utf8'),
          })
        })
        res.on('error', reject)
      },
    )
    req.setTimeout(options.timeoutMs ?? 15_000, () => {
      req.destroy(new Error('runner request timeout'))
    })
    req.on('error', reject)
    if (body) req.write(body)
    req.end()
  })
}

function sandboxRequest(code: string, language: SandboxRunRequest['language'] = 'python3.12') {
  return { task_id: randomUUID(), language, code } satisfies SandboxRunRequest
}

function parseJson<T>(value: string): T {
  return JSON.parse(value) as T
}

describe.skipIf(!enabled)('gVisor tool-runner security and resource isolation', () => {
  let client: ToolRunnerClient | undefined

  const runClient = (): ToolRunnerClient => {
    if (!client) throw new Error('runner client is not initialized')
    return client
  }

  beforeAll(() => {
    client = new ToolRunnerClient({
      baseUrl,
      caPath,
      certPath,
      keyPath,
      timeoutMs: 70_000,
    })
  })

  const runPython = (code: string) => runClient().run(sandboxRequest(code))

  afterAll(() => {
    client?.close()
  })

  it('serves health over mTLS and rejects missing or unauthorized client certificates', async () => {
    const health = await runClient().health()
    expect(health).toEqual({ status: 'ok', checks: { runsc: true, rootfs: true } })
    await expect(rawRequest({ path: '/health/live', useClientCert: false })).rejects.toThrow()
    if (hasWrongClientCert) {
      const wrong = await rawRequest({
        path: '/v1/execute',
        method: 'POST',
        body: JSON.stringify(sandboxRequest('print(1)')),
        clientCertPath: wrongCertPath,
        clientKeyPath: wrongKeyPath,
      })
      expect(wrong.statusCode).toBe(403)
      expect(parseJson<{ error: { code: string } }>(wrong.body).error.code).toBe('FORBIDDEN')
    }
  })

  it('rejects malformed, oversized and out-of-schema execution requests', async () => {
    const valid = sandboxRequest('print(1)')
    const invalidJson = await rawRequest({
      path: '/v1/execute',
      method: 'POST',
      body: '{',
    })
    expect(invalidJson.statusCode).toBe(400)
    expect(parseJson<{ error: { code: string } }>(invalidJson.body).error.code).toBe(
      'SANDBOX_INVALID_REQUEST',
    )
    const cases: Array<Record<string, unknown>> = [
      { ...valid, language: 'ruby' },
      { ...valid, task_id: 'not-a-uuid' },
      { ...valid, code: 'a'.repeat(32_769) },
      { ...valid, code: '你'.repeat(11_000) },
      { ...valid, extra: true },
    ]
    for (const payload of cases) {
      const res = await rawRequest({
        path: '/v1/execute',
        method: 'POST',
        body: JSON.stringify(payload),
      })
      expect(res.statusCode).toBe(400)
      expect(parseJson<{ error: { code: string } }>(res.body).error.code).toBe(
        'SANDBOX_INVALID_REQUEST',
      )
    }
    const oversized = await rawRequest({
      path: '/v1/execute',
      method: 'POST',
      body: JSON.stringify({ ...valid, code: 'x'.repeat(70_000) }),
    })
    expect(oversized.statusCode).toBe(413)
    expect(parseJson<{ error: { code: string } }>(oversized.body).error.code).toBe(
      'SANDBOX_INVALID_REQUEST',
    )
  })

  it('isolates identity, capabilities, filesystem, network, metadata and environment', async () => {
    const probeCode = `
import json, os, socket

def tcp_errno(host, port):
    sock = socket.socket()
    sock.settimeout(1)
    try:
        sock.connect((host, port))
        return 0
    except OSError as exc:
        return exc.errno or -1
    finally:
        sock.close()

status = {}
with open('/proc/self/status', 'r', encoding='utf-8') as handle:
    for line in handle:
        key, _, value = line.partition(':')
        if key in ('CapPrm', 'CapEff', 'NoNewPrivs', 'Seccomp'):
            status[key] = value.strip()

root_write_errno = 0
try:
    with open('/etc/agentstudio_probe', 'w', encoding='utf-8') as handle:
        handle.write('probe')
except OSError as exc:
    root_write_errno = exc.errno or -1

shadow_errno = 0
try:
    with open('/etc/shadow', 'r', encoding='utf-8') as handle:
        handle.read(1)
except OSError as exc:
    shadow_errno = exc.errno or -1

stats = os.statvfs('/workspace')
try:
    socket.getaddrinfo('example.com', 80)
    dns_errno = 0
except socket.gaierror as exc:
    dns_errno = exc.errno or -1

result = {
    'uid': os.getuid(),
    'gid': os.getgid(),
    'cwd': os.getcwd(),
    'hostname': socket.gethostname(),
    'proc': status,
    'root_write_errno': root_write_errno,
    'shadow_errno': shadow_errno,
    'workspace_bytes': stats.f_blocks * stats.f_frsize,
    'forbidden_paths': {
        candidate: os.path.exists(candidate)
        for candidate in (
            '/var/lib/agentstudio/tool-runner/rootfs',
            '/var/run/docker.sock',
            '/dev/kvm',
        )
    },
    'sensitive_env_keys': [
        key for key in os.environ
        if any(token in key.upper() for token in ('SECRET', 'TOKEN', 'PASSWORD', 'API_KEY', 'DATABASE', 'VAULT', 'TOOL_RUNNER'))
    ],
    'tcp_public_errno': tcp_errno('1.1.1.1', 80),
    'tcp_metadata_errno': tcp_errno('169.254.169.254', 80),
    'dns_errno': dns_errno,
}
print(json.dumps(result))
`
    const result = await runPython(probeCode)
    expect(result).toMatchObject({ exit_code: 0, timed_out: false, stderr: '' })
    const probe = parseJson<{
      uid: number
      gid: number
      cwd: string
      hostname: string
      proc: Record<string, string>
      root_write_errno: number
      shadow_errno: number
      workspace_bytes: number
      forbidden_paths: Record<string, boolean>
      sensitive_env_keys: string[]
      tcp_public_errno: number
      tcp_metadata_errno: number
      dns_errno: number
    }>(result.stdout)
    expect(probe.uid).toBe(65_534)
    expect(probe.gid).toBe(65_534)
    expect(probe.cwd).toBe('/workspace')
    expect(probe.hostname).toBe('sandbox')
    expect(probe.proc.CapPrm).toMatch(/^0+$/)
    expect(probe.proc.CapEff).toMatch(/^0+$/)
    expect(probe.proc.NoNewPrivs).toBe('1')
    expect([13, 30]).toContain(probe.root_write_errno)
    expect(probe.shadow_errno).not.toBe(0)
    expect(probe.workspace_bytes).toBe(64 * 1024 * 1024)
    expect(Object.values(probe.forbidden_paths).every((value) => value === false)).toBe(true)
    expect(probe.sensitive_env_keys).toEqual([])
    expect(probe.tcp_public_errno).not.toBe(0)
    expect(probe.tcp_metadata_errno).not.toBe(0)
    expect(probe.dns_errno).not.toBe(0)
  })

  it('enforces the 64 MB workspace limit exactly', async () => {
    const result = await runPython(`
import errno, json, os
fd = os.open('/workspace/fill.bin', os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
chunk = b'x' * 65536
written = 0
write_errno = 0
try:
    while written < 80 * 1024 * 1024:
        written += os.write(fd, chunk)
except OSError as exc:
    write_errno = exc.errno or -1
finally:
    os.close(fd)
print(json.dumps({'written': written, 'errno': write_errno}))
`)
    expect(result).toMatchObject({ exit_code: 0, timed_out: false, stderr: '' })
    const data = parseJson<{ written: number; errno: number }>(result.stdout)
    expect(data.written).toBe(64 * 1024 * 1024)
    expect(data.errno).not.toBe(0)
  })

  it('enforces the 512 MB memory limit and cleans up an OOM-killed process', async () => {
    const result = await runPython(`
buf = bytearray(600 * 1024 * 1024)
for index in range(0, len(buf), 4096):
    buf[index] = 1
print('survived')
`)
    expect(result.timed_out).toBe(false)
    expect(result.exit_code).toBe(137)
    expect(result.stdout).not.toContain('survived')
  })

  it('enforces the 1 vCPU quota across parallel processes', async () => {
    const result = await runPython(`
import json, multiprocessing, resource, time

def burn(seconds):
    end = time.monotonic() + seconds
    value = 0
    while time.monotonic() < end:
        value += 1
    return value

if __name__ == '__main__':
    started = time.monotonic()
    workers = [multiprocessing.Process(target=burn, args=(2.5,)) for _ in range(4)]
    for worker in workers:
        worker.start()
    for worker in workers:
        worker.join()
    wall = time.monotonic() - started
    usage = resource.getrusage(resource.RUSAGE_CHILDREN)
    cpu = usage.ru_utime + usage.ru_stime
    print(json.dumps({'wall': round(wall, 3), 'cpu': round(cpu, 3), 'ratio': round(cpu / wall, 3)}))
`)
    expect(result).toMatchObject({ exit_code: 0, timed_out: false, stderr: '' })
    const usage = parseJson<{ wall: number; cpu: number; ratio: number }>(result.stdout)
    expect(usage.wall).toBeGreaterThanOrEqual(2.2)
    expect(usage.cpu).toBeGreaterThan(0.5)
    expect(usage.ratio).toBeLessThan(1.8)
  })

  it('enforces the cgroup PIDs limit without waiting for the timeout', async () => {
    const result = await runPython(`
import os, signal, time
children = []
for _ in range(40):
    pid = os.fork()
    if pid == 0:
        time.sleep(10)
        os._exit(0)
    children.append(pid)
    print('spawned:%d' % len(children), flush=True)
for pid in children:
    try:
        os.kill(pid, signal.SIGKILL)
    except OSError:
        pass
print('limit_not_reached', flush=True)
`)
    expect(result.timed_out).toBe(false)
    expect(result.exit_code).not.toBe(0)
    expect(result.stdout).not.toContain('limit_not_reached')
  })

  it('truncates stdout and stderr at 32 KB without breaking UTF-8 characters', async () => {
    const asciiResult = await runPython(`
import sys
sys.stdout.write('a' * 40000)
sys.stderr.write('b' * 40000)
`)
    expect(asciiResult).toMatchObject({ exit_code: 0, timed_out: false })
    expect(Buffer.byteLength(asciiResult.stdout, 'utf8')).toBe(32_768)
    expect(Buffer.byteLength(asciiResult.stderr, 'utf8')).toBe(32_768)
    const unicodeResult = await runPython(`
import sys
sys.stdout.write('你' * 12000)
sys.stderr.write('é' * 20000)
`)
    expect(unicodeResult).toMatchObject({ exit_code: 0, timed_out: false })
    expect(Buffer.byteLength(unicodeResult.stdout, 'utf8')).toBeLessThanOrEqual(32_768)
    expect(Buffer.byteLength(unicodeResult.stderr, 'utf8')).toBeLessThanOrEqual(32_768)
    expect(unicodeResult.stdout.length).toBeGreaterThan(0)
    expect(unicodeResult.stderr.length).toBeGreaterThan(0)
    expect(unicodeResult.stdout).not.toContain('\uFFFD')
    expect(unicodeResult.stderr).not.toContain('\uFFFD')
  })

  it.skipIf(!runFull)(
    'enforces the 60-second timeout and returns exit 124 with timed_out',
    async () => {
      const started = Date.now()
      const result = await runPython(`
import time
print('before-timeout', flush=True)
time.sleep(120)
`)
      expect(result).toMatchObject({ exit_code: 124, timed_out: true })
      expect(result.stdout).toContain('before-timeout')
      expect(Date.now() - started).toBeGreaterThanOrEqual(55_000)
      expect(Date.now() - started).toBeLessThan(75_000)
    },
    85_000,
  )

  it.skipIf(expectMaxConcurrency !== 1)(
    'rejects an overlapping run with 429 SANDBOX_BUSY and accepts a later run',
    async () => {
      const first = rawRequest({
        path: '/v1/execute',
        method: 'POST',
        body: JSON.stringify(sandboxRequest('import time\ntime.sleep(2)\nprint("first")')),
      })
      await new Promise((resolve) => setTimeout(resolve, 400))
      const busy = await rawRequest({
        path: '/v1/execute',
        method: 'POST',
        body: JSON.stringify(sandboxRequest('print("second")')),
      })
      expect(busy.statusCode).toBe(429)
      expect(parseJson<{ error: { code: string } }>(busy.body).error.code).toBe('SANDBOX_BUSY')
      const firstResult = await first
      expect(firstResult.statusCode).toBe(200)
      expect(parseJson<{ exit_code: number; stdout: string }>(firstResult.body)).toMatchObject({
        exit_code: 0,
        stdout: 'first\n',
      })
      const later = await rawRequest({
        path: '/v1/execute',
        method: 'POST',
        body: JSON.stringify(sandboxRequest('print("later")')),
      })
      expect(later.statusCode).toBe(200)
      expect(parseJson<{ exit_code: number; stdout: string }>(later.body)).toMatchObject({
        exit_code: 0,
        stdout: 'later\n',
      })
    },
    20_000,
  )

  it('reports zero inflight runs after executions, kills and timeouts', async () => {
    const metrics = await rawRequest({ path: '/metrics' })
    expect(metrics.statusCode).toBe(200)
    expect(metrics.body).toContain('sandbox_runs_inflight 0')
    expect(metrics.body).toMatch(
      /sandbox_runs_total\{language="python3\.12",status="(succeeded|failed|timeout)"\} \d+/,
    )
  })
})
