import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import pg from 'pg'
import { loadConfig } from '@agentstudio/platform'
import { runMigrations } from './migrate.js'

const { Pool } = pg

async function main(): Promise<void> {
  const envFile = process.env['AGENTSTUDIO_ENV_FILE'] ?? '.env.test'
  if (existsSync(envFile)) process.loadEnvFile(envFile)
  const config = loadConfig()
  const migrationsDir = fileURLToPath(new URL('../../migrations', import.meta.url))
  const pool = new Pool({ connectionString: config.DATABASE_URL, max: 2 })
  try {
    const result = await runMigrations(pool, migrationsDir)
    // eslint-disable-next-line no-console
    console.log(JSON.stringify({ ok: true, applied: result.applied, skipped: result.skipped }))
  } finally {
    await pool.end()
  }
}

main().catch((err: unknown) => {
  // eslint-disable-next-line no-console
  console.error(err instanceof Error ? err.message : 'migration failed')
  process.exitCode = 1
})
