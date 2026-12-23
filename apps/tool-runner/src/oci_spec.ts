import type { SandboxLanguage } from '@agentstudio/contracts'
import type { SandboxLimits } from './config.js'

const SANDBOX_UID = 65_534
const SANDBOX_GID = 65_534

const LANGUAGE_ARGS: Record<SandboxLanguage, string[]> = {
  'python3.12': ['python3.12', '-I', '-'],
  node26: ['node', '--input-type=module', '-'],
}

export interface SandboxOciSpecOptions {
  rootfsPath: string
  language: SandboxLanguage
  limits: SandboxLimits
}

export function buildSandboxOciSpec(options: SandboxOciSpecOptions) {
  const { rootfsPath, language, limits } = options
  const workspaceKiB = Math.floor(limits.workspaceBytes / 1024)
  return {
    ociVersion: '1.0.2',
    process: {
      terminal: false,
      user: { uid: SANDBOX_UID, gid: SANDBOX_GID, additionalGids: [SANDBOX_GID] },
      args: LANGUAGE_ARGS[language],
      env: [
        'PATH=/usr/local/bin:/usr/bin:/bin',
        'HOME=/workspace',
        'TMPDIR=/workspace',
        'PYTHONDONTWRITEBYTECODE=1',
        'LANG=C.UTF-8',
      ],
      cwd: '/workspace',
      noNewPrivileges: true,
      capabilities: {
        bounding: [],
        effective: [],
        inheritable: [],
        permitted: [],
        ambient: [],
      },
      rlimits: [
        { type: 'RLIMIT_NPROC', hard: limits.pidsLimit, soft: limits.pidsLimit },
        { type: 'RLIMIT_NOFILE', hard: 128, soft: 128 },
        { type: 'RLIMIT_FSIZE', hard: limits.workspaceBytes, soft: limits.workspaceBytes },
      ],
    },
    root: { path: rootfsPath, readonly: true },
    hostname: 'sandbox',
    mounts: [
      {
        destination: '/proc',
        type: 'proc',
        source: 'proc',
        options: ['nosuid', 'noexec', 'nodev'],
      },
      {
        destination: '/dev',
        type: 'tmpfs',
        source: 'tmpfs',
        options: ['rw', 'nosuid', 'noexec', 'size=65536k', 'mode=755'],
      },
      {
        destination: '/workspace',
        type: 'tmpfs',
        source: 'tmpfs',
        options: ['rw', 'nosuid', 'nodev', 'noexec', `size=${workspaceKiB}k`, 'mode=1777'],
      },
    ],
    linux: {
      namespaces: [{ type: 'pid' }, { type: 'ipc' }, { type: 'uts' }, { type: 'mount' }],
      resources: {
        memory: { limit: limits.memoryLimitBytes, swap: limits.memoryLimitBytes },
        cpu: { quota: limits.cpuQuotaMicros, period: limits.cpuPeriodMicros },
        pids: { limit: limits.pidsLimit },
      },
      devices: [
        { path: '/dev/null', type: 'c', major: 1, minor: 3, fileMode: 438, uid: 0, gid: 0 },
        { path: '/dev/zero', type: 'c', major: 1, minor: 5, fileMode: 438, uid: 0, gid: 0 },
        { path: '/dev/random', type: 'c', major: 1, minor: 8, fileMode: 438, uid: 0, gid: 0 },
        { path: '/dev/urandom', type: 'c', major: 1, minor: 9, fileMode: 438, uid: 0, gid: 0 },
      ],
      maskedPaths: [
        '/proc/acpi',
        '/proc/kcore',
        '/proc/keys',
        '/proc/latency_stats',
        '/proc/timer_list',
        '/proc/timer_stats',
        '/proc/sched_debug',
        '/sys/firmware',
      ],
      readonlyPaths: [
        '/proc/asound',
        '/proc/bus',
        '/proc/fs',
        '/proc/irq',
        '/proc/sys',
        '/proc/sysrq-trigger',
      ],
    },
  }
}
