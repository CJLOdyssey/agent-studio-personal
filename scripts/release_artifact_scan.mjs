#!/usr/bin/env node
// Release artifact scanner: dependency advisories, tracked/source secrets, built-output checks.
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import yaml from 'yaml'

const ROOT = process.cwd()
const args = new Set(process.argv.slice(2))
const skipBuild = args.has('--skip-build')
const skipNetwork = args.has('--skip-network')
const outputArgIndex = process.argv.indexOf('--out')
const OUT =
  outputArgIndex > 0 ? process.argv[outputArgIndex + 1] : 'docs/m5_04_release_gate_scan.json'
const DIST_DIRS = ['apps/web/dist', 'apps/api/dist', 'apps/worker/dist', 'apps/tool-runner/dist']
const TEXT_EXTENSIONS = new Set(['.js', '.mjs', '.cjs', '.html', '.css', '.json', '.txt', '.map'])

const BANNED_BUILD_TERMS = [
  ['demo', /\bdemo\b/gi],
  ['mock', /\bmock\b/gi],
  ['演示', /演示/g],
  ['本地模拟', /本地模拟/g],
  ['模拟完成授权', /模拟完成授权/g],
  ['示例敏感词', /示例敏感词/g],
  ['demo:true', /demo\s*:\s*true/gi],
  ['sk-demo', /sk-demo/gi],
  ['mcp.example.com', /mcp\.example\.com/gi],
  ['演示种子', /演示种子/g],
  ['预设种子', /预设种子/g],
  ['seedData', /\bseedData\b/g],
  ['seedUsers', /\bseedUsers\b/g],
  ['seedDatabase', /\bseedDatabase\b/g],
]

const SECRET_PATTERNS = [
  ['private_key_block', /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/g],
  ['aws_access_key', /\bAKIA[0-9A-Z]{16}\b/g],
  ['github_token', /\b(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{20,})\b/g],
  ['provider_api_key', /\bsk-[A-Za-z0-9_-]{20,}\b/g],
  ['slack_token', /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g],
  ['google_api_key', /\bAIza[0-9A-Za-z_-]{35}\b/g],
  ['long_bearer_token', /\bBearer\s+[A-Za-z0-9._-]{30,}\b/g],
  ['vault_token', /\bhv[sr]\.[A-Za-z0-9_-]{20,}\b/g],
  ['database_url_with_password', /postgres(?:ql)?:\/\/[^:\s/]+:[^@\s/]+@[^\s'")]+/g],
]

const SENSITIVE_LOG_PATTERN =
  /api[_-]?key|secret|password|authorization|credential|access[_-]?token|refresh[_-]?token|request[_-]?body|response[_-]?body|tool[_-]?(?:args|arguments|params)|messages|prompt/i

function walk(dir, files = []) {
  if (!existsSync(dir)) return files
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name)
    const stat = statSync(full)
    if (stat.isDirectory()) walk(full, files)
    else if (TEXT_EXTENSIONS.has(path.extname(name)) && stat.size <= 50 * 1024 * 1024)
      files.push(full)
  }
  return files
}

function snippet(text, index, length) {
  const start = Math.max(0, index - 60)
  const end = Math.min(text.length, index + length + 80)
  return text.slice(start, end).replace(/\s+/g, ' ')
}

function scanPatternsInText(text, patterns) {
  const findings = []
  for (const [label, pattern] of patterns) {
    pattern.lastIndex = 0
    for (const match of text.matchAll(pattern)) {
      findings.push({
        label,
        match: match[0].slice(0, 120),
        snippet: snippet(text, match.index ?? 0, match[0].length),
      })
    }
  }
  return findings
}

function runBuild() {
  if (skipBuild) return { status: 'skipped', duration_ms: 0, reason: 'skip-build flag' }
  const started = Date.now()
  const result = spawnSync('pnpm', ['run', 'build'], {
    cwd: ROOT,
    encoding: 'utf8',
    maxBuffer: 20 * 1024 * 1024,
  })
  const duration = Date.now() - started
  return {
    status: result.status === 0 ? 'passed' : 'failed',
    exit_code: result.status,
    duration_ms: duration,
    stdout_tail: (result.stdout ?? '').slice(-2000),
    stderr_tail: (result.stderr ?? '').slice(-2000),
  }
}

function scanBuildOutputs() {
  const files = DIST_DIRS.flatMap((dir) => walk(path.join(ROOT, dir)))
  const missingDirs = DIST_DIRS.filter((dir) => !existsSync(path.join(ROOT, dir)))
  const findings = []
  const secretFindings = []
  const consoleLogs = { total: 0, sensitive: [] }
  let bytes = 0
  for (const file of files) {
    const rel = path.relative(ROOT, file).split(path.sep).join('/')
    const text = readFileSync(file, 'utf8')
    bytes += Buffer.byteLength(text)
    for (const finding of scanPatternsInText(text, BANNED_BUILD_TERMS)) {
      findings.push({ file: rel, ...finding })
    }
    for (const finding of scanPatternsInText(text, SECRET_PATTERNS)) {
      secretFindings.push({ file: rel, ...finding })
    }
    const logPattern = /console\.log\s*\(/g
    for (const match of text.matchAll(logPattern)) {
      consoleLogs.total += 1
      const context = text.slice(match.index ?? 0, (match.index ?? 0) + 260)
      if (SENSITIVE_LOG_PATTERN.test(context)) {
        consoleLogs.sensitive.push({
          file: rel,
          snippet: context.replace(/\s+/g, ' ').slice(0, 220),
        })
      }
    }
  }
  return {
    status:
      missingDirs.length === 0 &&
      findings.length === 0 &&
      secretFindings.length === 0 &&
      consoleLogs.sensitive.length === 0
        ? 'passed'
        : 'failed',
    scanned_dirs: DIST_DIRS,
    missing_dirs: missingDirs,
    files_scanned: files.length,
    bytes_scanned: bytes,
    banned_term_findings: findings,
    secret_findings: secretFindings,
    console_log: consoleLogs,
  }
}

function sourceFiles() {
  let tracked = []
  try {
    tracked = execFileSync('git', ['ls-files'], { cwd: ROOT, encoding: 'utf8' }).trim().split('\n')
  } catch {
    tracked = []
  }
  const prefixes = ['apps/', 'packages/', 'scripts/', '.github/workflows/']
  const rootFiles = new Set(['.env.example', 'package.json', 'pnpm-workspace.yaml'])
  return tracked.filter((file) => {
    if (!file) return false
    if (file.includes('/dist/') || file.includes('node_modules/')) return false
    if (/(^|\/)(?:fixtures|tests)\//.test(file)) return false
    if (/\.(?:test|spec)\.[cm]?[jt]sx?$/.test(file)) return false
    if (/^scripts\/.*(?:_e2e|_visual_capture|_browser_regression)\.mjs$/.test(file)) return false
    return rootFiles.has(file) || prefixes.some((prefix) => file.startsWith(prefix))
  })
}

function isAllowedPlaceholderFinding(file, finding) {
  if (finding.label !== 'database_url_with_password') return false
  if (file === '.env.example' && finding.match.includes('change_me@')) return true
  if (file === '.github/workflows/ci.yml' && finding.match.includes('@127.0.0.1:5432/')) return true
  return false
}

function scanSecrets() {
  const files = sourceFiles()
  const findings = []
  let bytes = 0
  for (const rel of files) {
    const file = path.join(ROOT, rel)
    if (!existsSync(file)) continue
    const text = readFileSync(file, 'utf8')
    bytes += Buffer.byteLength(text)
    for (const finding of scanPatternsInText(text, SECRET_PATTERNS)) {
      if (!isAllowedPlaceholderFinding(rel, finding)) findings.push({ file: rel, ...finding })
    }
  }
  let tracked = []
  try {
    tracked = execFileSync('git', ['ls-files'], { cwd: ROOT, encoding: 'utf8' }).trim().split('\n')
  } catch {
    tracked = []
  }
  const sensitiveFiles = tracked.filter(
    (file) =>
      file &&
      !file.endsWith('.env.example') &&
      /(^|\/)\.env(?:\.|$)|\.(?:pem|key|p12|pfx)$|(^|\/)id_(?:rsa|ed25519)$/.test(file),
  )
  return {
    status: findings.length === 0 && sensitiveFiles.length === 0 ? 'passed' : 'failed',
    files_scanned: files.length,
    bytes_scanned: bytes,
    tracked_sensitive_files: sensitiveFiles,
    findings,
  }
}

function lockPackages() {
  const raw = readFileSync(path.join(ROOT, 'pnpm-lock.yaml'), 'utf8')
  const docs = yaml.parseAllDocuments(raw).map((doc) => doc.toJS())
  const lock = docs.reduce((best, current) =>
    Object.keys(current?.packages ?? {}).length > Object.keys(best?.packages ?? {}).length
      ? current
      : best,
  )
  const packages = new Map()
  for (const key of Object.keys(lock?.packages ?? {})) {
    const clean = key.split('(')[0]
    const at = clean.lastIndexOf('@')
    if (at <= 0) continue
    const name = clean.slice(0, at)
    const version = clean.slice(at + 1)
    if (!version || version.startsWith('@')) continue
    packages.set(`${name}@${version}`, { name, version })
  }
  return [...packages.values()].sort((a, b) =>
    `${a.name}@${a.version}`.localeCompare(`${b.name}@${b.version}`),
  )
}

function parseCvssV3(vector) {
  const metrics = {}
  for (const part of vector.split('/')) {
    const [key, value] = part.split(':')
    if (key && value) metrics[key] = value
  }
  const roundup = (input) => Math.ceil(input * 10) / 10
  const av = { N: 0.85, A: 0.62, L: 0.55, P: 0.2 }[metrics.AV]
  const ac = { L: 0.77, H: 0.44 }[metrics.AC]
  const ui = { N: 0.85, R: 0.62 }[metrics.UI]
  const scopeChanged = metrics.S === 'C'
  const pr = scopeChanged
    ? { N: 0.85, L: 0.68, H: 0.5 }[metrics.PR]
    : { N: 0.85, L: 0.62, H: 0.27 }[metrics.PR]
  const cia = { H: 0.56, L: 0.22, N: 0 }[metrics.C]
  const integrity = { H: 0.56, L: 0.22, N: 0 }[metrics.I]
  const availability = { H: 0.56, L: 0.22, N: 0 }[metrics.A]
  if ([av, ac, ui, pr, cia, integrity, availability].some((value) => value === undefined))
    return null
  const iss = 1 - (1 - cia) * (1 - integrity) * (1 - availability)
  const impact = scopeChanged ? 7.52 * (iss - 0.029) - 3.25 * (iss - 0.02) ** 15 : 6.42 * iss
  if (impact <= 0) return 0
  const exploitability = 8.22 * av * ac * pr * ui
  const base = scopeChanged
    ? Math.min(1.08 * (impact + exploitability), 10)
    : Math.min(impact + exploitability, 10)
  return roundup(base)
}

function severityLabelFromScore(score) {
  if (score >= 9) return 'critical'
  if (score >= 7) return 'high'
  if (score >= 4) return 'moderate'
  if (score > 0) return 'low'
  return 'none'
}

function severityOf(detail) {
  const databaseSeverity = String(detail?.database_specific?.severity ?? '').toLowerCase()
  if (['critical', 'high', 'moderate', 'medium', 'low'].includes(databaseSeverity)) {
    return databaseSeverity === 'medium' ? 'moderate' : databaseSeverity
  }
  for (const item of detail?.severity ?? []) {
    if (String(item.type).startsWith('CVSS_V3')) {
      const score = parseCvssV3(String(item.score))
      if (score !== null) return severityLabelFromScore(score)
    }
  }
  return 'unknown'
}

function fixedVersionsOf(detail) {
  const fixed = new Set()
  for (const affected of detail?.affected ?? []) {
    for (const range of affected.ranges ?? []) {
      for (const event of range.events ?? []) {
        if (event.fixed) fixed.add(String(event.fixed))
      }
    }
  }
  return [...fixed]
}

async function fetchJson(url, options, attempts = 3) {
  let lastError
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      const response = await fetch(url, { ...options, signal: AbortSignal.timeout(30_000) })
      if (!response.ok) throw new Error(`HTTP ${response.status}`)
      return await response.json()
    } catch (error) {
      lastError = error
      if (attempt < attempts) await new Promise((resolve) => setTimeout(resolve, 700 * attempt))
    }
  }
  throw lastError
}

async function scanDependencies() {
  const packages = lockPackages()
  if (skipNetwork) {
    return {
      status: 'skipped',
      ecosystem: 'npm',
      packages_scanned: packages.length,
      reason: 'skip-network flag',
    }
  }
  const queries = packages.map((pkg) => ({
    package: { ecosystem: 'npm', name: pkg.name },
    version: pkg.version,
  }))
  const vulnerable = []
  let unresolvedChunks = 0
  for (let offset = 0; offset < queries.length; offset += 100) {
    const chunk = queries.slice(offset, offset + 100)
    try {
      const result = await fetchJson('https://api.osv.dev/v1/querybatch', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ queries: chunk }),
      })
      if (!Array.isArray(result.results) || result.results.length !== chunk.length) {
        unresolvedChunks += 1
        continue
      }
      result.results.forEach((item, index) => {
        if (item?.vulns?.length) {
          vulnerable.push({
            package: chunk[index].package.name,
            version: chunk[index].version,
            ids: item.vulns.map((v) => v.id),
          })
        }
      })
    } catch {
      unresolvedChunks += 1
    }
  }
  const details = new Map()
  const ids = [...new Set(vulnerable.flatMap((item) => item.ids))]
  for (const id of ids) {
    try {
      const detail = await fetchJson(`https://api.osv.dev/v1/vulns/${encodeURIComponent(id)}`, {
        method: 'GET',
      })
      details.set(id, detail)
    } catch {
      // Missing detail remains unknown severity and blocks acceptance.
    }
  }
  const findings = vulnerable.map((item) => {
    const advisories = item.ids.map((id) => {
      const detail = details.get(id)
      return {
        id,
        severity: detail ? severityOf(detail) : 'unknown',
        summary: detail?.summary ?? 'OSV detail unavailable',
        fixed_versions: detail ? fixedVersionsOf(detail) : [],
      }
    })
    const rank = { critical: 4, high: 3, moderate: 2, low: 1, unknown: 2, none: 0 }
    const severity = advisories.reduce(
      (worst, advisory) => (rank[advisory.severity] > rank[worst] ? advisory.severity : worst),
      'none',
    )
    return { package: item.package, version: item.version, severity, advisories }
  })
  const blocking = findings.filter((item) =>
    ['critical', 'high', 'unknown'].includes(item.severity),
  )
  const severityCounts = { critical: 0, high: 0, moderate: 0, low: 0, unknown: 0 }
  for (const item of findings)
    severityCounts[item.severity] = (severityCounts[item.severity] ?? 0) + 1
  return {
    status: unresolvedChunks === 0 && blocking.length === 0 ? 'passed' : 'failed',
    source: 'OSV.dev querybatch',
    ecosystem: 'npm',
    lockfile: 'pnpm-lock.yaml',
    packages_scanned: packages.length,
    unresolved_chunks: unresolvedChunks,
    severity_counts: severityCounts,
    blocking_findings: blocking.length,
    findings,
  }
}

function scanImages() {
  const index = process.argv.indexOf('--image-scan')
  const rel =
    index > 0 && process.argv[index + 1] ? process.argv[index + 1] : 'docs/m5_04_image_scan.json'
  const full = path.resolve(ROOT, rel)
  if (!existsSync(full)) {
    return {
      status: 'blocked',
      reason:
        'No image scan manifest is available; build candidate images and run an image vulnerability/secret scanner first.',
      manifest: rel,
      images: [],
      findings: [],
    }
  }
  let manifest
  try {
    manifest = JSON.parse(readFileSync(full, 'utf8'))
  } catch (error) {
    return {
      status: 'failed',
      reason: `Image scan manifest is not valid JSON: ${error.message}`,
      manifest: rel,
      images: [],
      findings: [{ kind: 'invalid_manifest', manifest: rel }],
    }
  }
  const expectedImages = ['api', 'worker', 'tool-runner', 'web']
  const images = Array.isArray(manifest.images) ? manifest.images : []
  const findings = []
  for (const name of expectedImages) {
    const image = images.find((item) => item?.name === name)
    if (!image) {
      findings.push({ kind: 'missing_image', image: name })
      continue
    }
    const counts = image.severity_counts ?? {}
    if (
      image.scan_status !== 'passed' ||
      (counts.critical ?? 0) > 0 ||
      (counts.high ?? 0) > 0 ||
      (counts.unknown ?? 0) > 0 ||
      (image.secret_count ?? 0) > 0 ||
      (image.blocking_findings ?? 0) > 0
    ) {
      findings.push({
        kind: 'blocking_image_findings',
        image: name,
        severity_counts: counts,
        secret_count: image.secret_count ?? 0,
        blocking_findings: image.blocking_findings ?? 0,
      })
    }
    if (
      typeof image.manifest_digest !== 'string' ||
      !/^sha256:[0-9a-f]{64}$/.test(image.manifest_digest)
    ) {
      findings.push({ kind: 'invalid_manifest_digest', image: name })
    }
  }
  const extraImages = images.filter((item) => !expectedImages.includes(item?.name))
  if (manifest.schema !== 'agentstudio.image_scan.v1')
    findings.push({ kind: 'unexpected_schema', schema: manifest.schema ?? null })
  if (extraImages.length > 0)
    findings.push({
      kind: 'unexpected_images',
      images: extraImages.map((item) => item?.name ?? 'unknown'),
    })
  if (manifest.all_images_passed !== true || manifest.summary?.blocking_findings !== 0) {
    findings.push({
      kind: 'manifest_not_passed',
      all_images_passed: manifest.all_images_passed ?? null,
      blocking_findings: manifest.summary?.blocking_findings ?? null,
    })
  }
  const status = findings.length === 0 ? 'passed' : 'failed'
  return {
    status,
    source: manifest.scanner
      ? `${manifest.scanner.name} ${manifest.scanner.version} (${(manifest.scanner.scanners ?? []).join(',')})`
      : 'image scanner',
    manifest: rel,
    generated_at: manifest.generated_at ?? null,
    vulnerability_db_updated_at: manifest.scanner?.vulnerability_db?.updated_at ?? null,
    build: {
      dockerfile_sha256: manifest.build?.dockerfile_sha256 ?? null,
      source_revision: manifest.build?.source_revision ?? null,
      docker_buildx_executed: manifest.build?.docker_buildx_executed ?? null,
      local_build_method: manifest.build?.local_build_method ?? null,
    },
    summary: manifest.summary ?? null,
    images: images.map((image) => ({
      name: image.name,
      image: image.image ?? null,
      manifest_digest: image.manifest_digest ?? null,
      config_digest: image.config_digest ?? null,
      base_image: image.base_image ?? null,
      user: image.user ?? null,
      scan_status: image.scan_status ?? null,
      severity_counts: image.severity_counts ?? null,
      vulnerability_count: image.vulnerability_count ?? null,
      secret_count: image.secret_count ?? null,
      trivy_created_at: image.trivy_created_at ?? null,
    })),
    findings,
  }
}

function main() {
  const started = new Date().toISOString()
  const build = runBuild()
  const buildScan = scanBuildOutputs()
  if (build.status !== 'passed' && buildScan.status === 'passed') buildScan.status = 'failed'
  const secretScan = scanSecrets()
  return scanDependencies().then((dependencyScan) => {
    const imageScan = scanImages()
    const failedChecks = []
    if (dependencyScan.status !== 'passed')
      failedChecks.push(`dependency_scan:${dependencyScan.status}`)
    if (secretScan.status !== 'passed') failedChecks.push(`secret_scan:${secretScan.status}`)
    if (buildScan.status !== 'passed') failedChecks.push(`build_scan:${buildScan.status}`)
    if (imageScan.status === 'failed') failedChecks.push(`image_scan:${imageScan.status}`)
    const blockers = []
    if (imageScan.status === 'blocked') blockers.push('image_scan_not_executed_no_candidate_image')
    if (imageScan.status === 'failed') blockers.push('image_scan_failed')
    const report = {
      schema: 'agentstudio.release_artifact_scan.v1',
      generated_at: new Date().toISOString(),
      started_at: started,
      commit: (() => {
        try {
          return execFileSync('git', ['rev-parse', 'HEAD'], { cwd: ROOT, encoding: 'utf8' }).trim()
        } catch {
          return null
        }
      })(),
      worktree_dirty: (() => {
        try {
          return (
            execFileSync('git', ['status', '--porcelain'], { cwd: ROOT, encoding: 'utf8' }).trim()
              .length > 0
          )
        } catch {
          return null
        }
      })(),
      build,
      checks: {
        dependency_scan: dependencyScan,
        secret_scan: secretScan,
        build_scan: buildScan,
        image_scan: imageScan,
      },
      failed_checks: failedChecks,
      blockers,
      automated_checks_passed: failedChecks.length === 0,
      release_gate_passed: failedChecks.length === 0 && blockers.length === 0,
    }
    const outFile = path.resolve(ROOT, OUT)
    writeFileSync(outFile, `${JSON.stringify(report, null, 2)}\n`)
    console.log(
      JSON.stringify(
        {
          output: OUT,
          automated_checks_passed: report.automated_checks_passed,
          release_gate_passed: report.release_gate_passed,
          dependency: {
            status: dependencyScan.status,
            packages: dependencyScan.packages_scanned,
            counts: dependencyScan.severity_counts,
          },
          secret: {
            status: secretScan.status,
            files: secretScan.files_scanned,
            findings: secretScan.findings.length,
          },
          build: {
            status: buildScan.status,
            build_status: build.status,
            files: buildScan.files_scanned,
            banned: buildScan.banned_term_findings.length,
            secrets: buildScan.secret_findings.length,
            sensitive_logs: buildScan.console_log.sensitive.length,
          },
          image: {
            status: imageScan.status,
            manifest: imageScan.manifest,
            images: imageScan.images.length,
            findings: imageScan.findings.length,
          },
          blockers,
        },
        null,
        2,
      ),
    )
    if (!report.automated_checks_passed) process.exitCode = 1
  })
}

main().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
