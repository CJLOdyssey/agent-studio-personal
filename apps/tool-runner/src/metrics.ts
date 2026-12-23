import type { SandboxLanguage } from '@agentstudio/contracts'

export type SandboxRunStatus = 'succeeded' | 'failed' | 'timeout' | 'error'

export class SandboxMetrics {
  private readonly runs = new Map<string, number>()
  private readonly durationSeconds = new Map<string, number>()
  private readonly durationCounts = new Map<string, number>()
  private inFlight = 0

  beginRun(): void {
    this.inFlight += 1
  }

  endRun(): void {
    this.inFlight = Math.max(0, this.inFlight - 1)
  }

  recordRun(language: SandboxLanguage, status: SandboxRunStatus, durationMs: number): void {
    const runKey = `${language}|${status}`
    this.runs.set(runKey, (this.runs.get(runKey) ?? 0) + 1)
    const seconds = Math.max(0, durationMs) / 1000
    this.durationSeconds.set(language, (this.durationSeconds.get(language) ?? 0) + seconds)
    this.durationCounts.set(language, (this.durationCounts.get(language) ?? 0) + 1)
  }

  renderPrometheus(): string {
    const lines = [
      '# HELP sandbox_runs_total One-shot isolated sandbox runs by language and terminal status.',
      '# TYPE sandbox_runs_total counter',
    ]
    for (const key of [...this.runs.keys()].sort()) {
      const [language, status] = key.split('|')
      lines.push(
        `sandbox_runs_total{language="${language}",status="${status}"} ${this.runs.get(key)}`,
      )
    }
    lines.push(
      '# HELP sandbox_runs_inflight Currently executing isolated sandbox runs.',
      '# TYPE sandbox_runs_inflight gauge',
      `sandbox_runs_inflight ${this.inFlight}`,
      '# HELP sandbox_run_duration_seconds Duration of accepted sandbox runs.',
      '# TYPE sandbox_run_duration_seconds summary',
    )
    for (const language of [...this.durationCounts.keys()].sort()) {
      const sum = this.durationSeconds.get(language) ?? 0
      const count = this.durationCounts.get(language) ?? 0
      lines.push(
        `sandbox_run_duration_seconds_sum{language="${language}"} ${sum.toFixed(6)}`,
        `sandbox_run_duration_seconds_count{language="${language}"} ${count}`,
      )
    }
    return `${lines.join('\n')}\n`
  }
}
