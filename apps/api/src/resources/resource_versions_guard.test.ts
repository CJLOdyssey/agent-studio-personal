import { readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const REPO_ROOT = process.cwd()
const APPEND_FUNCTION_FILE = path.join('apps', 'api', 'src', 'resources', 'resource_versions.ts')
const BACKFILL_MIGRATION = path.join('apps', 'api', 'migrations', '0023_resource_versions.sql')
const SCAN_ROOTS = ['apps', 'packages', 'scripts']
const IGNORED_DIRS = new Set(['node_modules', 'dist', '.next', 'coverage'])
const SQL_FILE_PATTERN = /\.(?:ts|tsx|mjs|js|sql)$/

const INSERT_VERSION_SQL = /\bINSERT\s+INTO\s+resource_versions\b/gi
const UPDATE_VERSION_SQL = /\bUPDATE\s+resource_versions\b/gi
const DELETE_VERSION_SQL = /\bDELETE\s+(?:FROM\s+)?resource_versions\b/gi

function walk(root: string): string[] {
  const files: string[] = []
  for (const entry of readdirSync(root)) {
    if (IGNORED_DIRS.has(entry)) continue
    const absolute = path.join(root, entry)
    const stat = statSync(absolute)
    if (stat.isDirectory()) {
      files.push(...walk(absolute))
    } else if (SQL_FILE_PATTERN.test(entry)) {
      files.push(absolute)
    }
  }
  return files
}

function matchCount(pattern: RegExp, text: string): number {
  pattern.lastIndex = 0
  return text.match(pattern)?.length ?? 0
}

describe('resource_versions single writer guard', () => {
  it('detects forbidden version-history statements case-insensitively', () => {
    const table = 'resource_versions'
    expect(matchCount(INSERT_VERSION_SQL, `insert ${'into'} ${table} (version) values (1)`)).toBe(1)
    expect(matchCount(UPDATE_VERSION_SQL, `update ${table} set content = $1`)).toBe(1)
    expect(matchCount(DELETE_VERSION_SQL, `delete from ${table} where version = 1`)).toBe(1)
    expect(matchCount(DELETE_VERSION_SQL, `delete ${table}`)).toBe(1)
  })

  it('only allows history inserts in appendResourceVersion and the backfill migration', () => {
    const repo = path.resolve(REPO_ROOT)
    const files = SCAN_ROOTS.flatMap((root) => walk(path.join(repo, root)))
    const insertSites = files
      .filter((file) => matchCount(INSERT_VERSION_SQL, readFileSync(file, 'utf8')) > 0)
      .map((file) => path.relative(repo, file))

    expect(insertSites.sort()).toEqual([APPEND_FUNCTION_FILE, BACKFILL_MIGRATION].sort())

    const writerSource = readFileSync(path.join(repo, APPEND_FUNCTION_FILE), 'utf8')
    const functionMatch =
      /export\s+async\s+function\s+appendResourceVersion\b[\s\S]*?\n}\s*(?:export|$)/.exec(
        writerSource,
      )
    expect(functionMatch, 'appendResourceVersion must remain a top-level function').toBeTruthy()
    expect(matchCount(INSERT_VERSION_SQL, functionMatch?.[0] ?? '')).toBe(1)
  })

  it('never updates or deletes resource_versions anywhere in the repository', () => {
    const repo = path.resolve(REPO_ROOT)
    const files = SCAN_ROOTS.flatMap((root) => walk(path.join(repo, root)))
    const offenders: string[] = []
    for (const file of files) {
      const text = readFileSync(file, 'utf8')
      if (matchCount(UPDATE_VERSION_SQL, text) > 0 || matchCount(DELETE_VERSION_SQL, text) > 0) {
        offenders.push(path.relative(repo, file))
      }
    }
    expect(offenders).toEqual([])
  })
})
