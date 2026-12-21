import { createHash } from 'node:crypto'
import { readdir, readFile } from 'node:fs/promises'
import path from 'node:path'
import type { Pool, PoolClient } from 'pg'

export interface MigrationResult {
  applied: string[]
  skipped: string[]
}

export function checksumSql(sql: string): string {
  return createHash('sha256').update(sql).digest('hex')
}

async function ensureMigrationTable(client: PoolClient): Promise<void> {
  await client.query(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      name text PRIMARY KEY,
      checksum text NOT NULL,
      applied_at timestamptz NOT NULL DEFAULT now()
    )
  `)
}

export async function runMigrations(pool: Pool, migrationsDir: string): Promise<MigrationResult> {
  const files = (await readdir(migrationsDir)).filter((name) => name.endsWith('.sql')).sort()
  const result: MigrationResult = { applied: [], skipped: [] }
  const client = await pool.connect()
  try {
    await client.query("SELECT pg_advisory_lock(hashtext('agentstudio_migrations'))")
    await ensureMigrationTable(client)
    for (const name of files) {
      const sql = await readFile(path.join(migrationsDir, name), 'utf8')
      const checksum = checksumSql(sql)
      const existing = await client.query<{ checksum: string }>(
        'SELECT checksum FROM schema_migrations WHERE name = $1',
        [name],
      )
      if (existing.rowCount && existing.rows[0]) {
        if (existing.rows[0].checksum !== checksum) {
          throw new Error(`Migration checksum mismatch for ${name}`)
        }
        result.skipped.push(name)
        continue
      }
      await client.query('BEGIN')
      try {
        await client.query(sql)
        await client.query('INSERT INTO schema_migrations (name, checksum) VALUES ($1, $2)', [
          name,
          checksum,
        ])
        await client.query('COMMIT')
        result.applied.push(name)
      } catch (err) {
        await client.query('ROLLBACK')
        throw err
      }
    }
    return result
  } finally {
    await client
      .query("SELECT pg_advisory_unlock(hashtext('agentstudio_migrations'))")
      .catch(() => undefined)
    client.release()
  }
}
