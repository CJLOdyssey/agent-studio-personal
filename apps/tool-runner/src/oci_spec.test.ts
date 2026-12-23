import { describe, expect, it } from 'vitest'
import type { SandboxLimits } from './config.js'
import { buildSandboxOciSpec } from './oci_spec.js'

const LIMITS: SandboxLimits = {
  timeoutMs: 60_000,
  memoryLimitBytes: 512 * 1024 * 1024,
  cpuQuotaMicros: 100_000,
  cpuPeriodMicros: 100_000,
  pidsLimit: 64,
  workspaceBytes: 64 * 1024 * 1024,
  maxOutputBytes: 32_768,
}

describe('buildSandboxOciSpec', () => {
  it('builds a read-only, non-root, capability-free gVisor OCI spec with no host mounts', () => {
    const spec = buildSandboxOciSpec({
      rootfsPath: '/var/lib/agentstudio/tool-runner/rootfs',
      language: 'python3.12',
      limits: LIMITS,
    })
    expect(spec.root).toEqual({ path: '/var/lib/agentstudio/tool-runner/rootfs', readonly: true })
    expect(spec.process.terminal).toBe(false)
    expect(spec.process.cwd).toBe('/workspace')
    expect(spec.process.user).toEqual({ uid: 65_534, gid: 65_534, additionalGids: [65_534] })
    expect(spec.process.noNewPrivileges).toBe(true)
    expect(spec.process.capabilities).toEqual({
      bounding: [],
      effective: [],
      inheritable: [],
      permitted: [],
      ambient: [],
    })
    expect(spec.process.args).toEqual(['python3.12', '-I', '-'])
    expect(spec.process.rlimits).toEqual(
      expect.arrayContaining([
        { type: 'RLIMIT_NPROC', hard: 64, soft: 64 },
        { type: 'RLIMIT_FSIZE', hard: 64 * 1024 * 1024, soft: 64 * 1024 * 1024 },
      ]),
    )
    expect(spec.linux.resources).toEqual({
      memory: { limit: 512 * 1024 * 1024, swap: 512 * 1024 * 1024 },
      cpu: { quota: 100_000, period: 100_000 },
      pids: { limit: 64 },
    })
    expect(spec.linux.namespaces).toEqual([
      { type: 'pid' },
      { type: 'ipc' },
      { type: 'uts' },
      { type: 'mount' },
    ])
    expect(spec.hostname).toBe('sandbox')
    for (const mount of spec.mounts) {
      expect(['proc', 'tmpfs']).toContain(mount.type)
      expect(mount.source).not.toContain('/')
      expect(['/proc', '/dev', '/workspace']).toContain(mount.destination)
    }
    const workspace = spec.mounts.find((mount) => mount.destination === '/workspace')!
    expect(workspace.options).toEqual(
      expect.arrayContaining(['rw', 'nosuid', 'nodev', 'noexec', 'size=65536k', 'mode=1777']),
    )
    expect(JSON.stringify(spec)).not.toContain('docker.sock')
    expect(JSON.stringify(spec)).not.toContain('169.254.169.254')
  })

  it('runs Node 26.15 from stdin in module mode', () => {
    const spec = buildSandboxOciSpec({
      rootfsPath: '/rootfs',
      language: 'node26',
      limits: LIMITS,
    })
    expect(spec.process.args).toEqual(['node', '--input-type=module', '-'])
    expect(spec.root.readonly).toBe(true)
  })
})
