import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { cp, mkdtemp, appendFile, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import pg from 'pg'
import { runMigrations } from './migrate.js'

const { Pool } = pg
const enabled = process.env.RUN_INTEGRATION === '1'

describe.skipIf(!enabled)('M1-05 migration integration', () => {
  const sourceDir = path.resolve(import.meta.dirname, '../../migrations')
  const schema = `m1_05_migrate_${Date.now()}_${Math.floor(Math.random() * 1e6)}`
  const databaseUrl = process.env.MIGRATION_DATABASE_URL ?? process.env.DATABASE_URL ?? ''
  let adminPool: pg.Pool
  let testPool: pg.Pool
  let tempDir: string

  beforeAll(async () => {
    if (!databaseUrl) throw new Error('DATABASE_URL is required for migration integration tests')
    adminPool = new Pool({ connectionString: databaseUrl, max: 1 })
    await adminPool.query(`CREATE SCHEMA ${schema}`)
    testPool = new Pool({
      connectionString: databaseUrl,
      max: 2,
      options: `-c search_path=${schema},public`,
    })
    tempDir = await mkdtemp(path.join(tmpdir(), 'agentstudio-migrations-'))
    for (const file of await readdir(sourceDir)) {
      if (file.endsWith('.sql')) await cp(path.join(sourceDir, file), path.join(tempDir, file))
    }
  }, 30_000)

  afterAll(async () => {
    await testPool?.end().catch(() => undefined)
    await adminPool?.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`).catch(() => undefined)
    await adminPool?.end().catch(() => undefined)
    if (tempDir) await rm(tempDir, { recursive: true, force: true })
  })

  it('applies all migrations on a fresh schema and is idempotent on rerun', async () => {
    const first = await runMigrations(testPool, tempDir)
    expect(first.applied).toEqual([
      '0001_init.sql',
      '0002_auth.sql',
      '0003_audit_rls.sql',
      '0004_account_deletion.sql',
      '0005_files.sql',
      '0006_models.sql',
      '0007_chat.sql',
      '0008_budget_privacy_notifications.sql',
      '0009_knowledge_base_files.sql',
      '0010_kb_document_ingest.sql',
      '0011_kb_chunks_indexing.sql',
      '0012_chat_citations.sql',
      '0013_agents.sql',
      '0014_projects.sql',
      '0015_todos.sql',
      '0016_scheduled_tasks.sql',
      '0017_scheduled_task_custom_schedule.sql',
      '0018_tool_calls.sql',
      '0019_tool_mcp_resources.sql',
      '0020_message_tool_calls.sql',
      '0021_auth_password.sql',
      '0022_kb_document_parse_meta.sql',
      '0023_resource_versions.sql',
      '0024_kb_doc_folders.sql',
      '0025_kb_websites.sql',
    ])
    expect(first.skipped).toEqual([])

    const tables = await testPool.query<{ table_name: string }>(
      `SELECT table_name FROM information_schema.tables WHERE table_schema = $1 ORDER BY table_name`,
      [schema],
    )
    expect(tables.rows.map((r) => r.table_name)).toEqual([
      'agents',
      'artifact_versions',
      'artifacts',
      'assistant_memories',
      'async_jobs',
      'audit_logs',
      'auth_sessions',
      'cleanup_jobs',
      'conversations',
      'files',
      'integration_credentials',
      'kb_chunks',
      'kb_doc_folders',
      'kb_document_staging',
      'kb_documents',
      'kb_folders',
      'kb_test_history',
      'kb_websites',
      'knowledge_bases',
      'mcp_servers',
      'message_citations',
      'messages',
      'models',
      'notifications',
      'outbox',
      'project_files',
      'project_kbs',
      'project_memories',
      'projects',
      'providers',
      'request_idempotency',
      'resource_versions',
      'resources',
      'scheduled_tasks',
      'schema_migrations',
      'task_runs',
      'todo_subtasks',
      'todos',
      'tool_calls',
      'tools',
      'usage_events',
      'usage_monthly_budget_counters',
      'user_settings',
      'users',
    ])

    const asyncJobsRls = await testPool.query<{ relrowsecurity: boolean }>(
      `SELECT c.relrowsecurity
       FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = $1 AND c.relname = 'async_jobs'`,
      [schema],
    )
    expect(asyncJobsRls.rows[0]?.relrowsecurity).toBe(true)

    const vector = await testPool.query<{ extversion: string }>(
      `SELECT extversion FROM pg_extension WHERE extname = 'vector'`,
    )
    expect(vector.rows[0]?.extversion).toMatch(/^1\.0/)

    const inserted = await testPool.query<{ id: string }>(
      `INSERT INTO users (email, email_hash) VALUES ('integration@example.test', decode(repeat('ab', 32), 'hex'))
       RETURNING id`,
    )
    expect(inserted.rows[0]?.id).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
    )

    const second = await runMigrations(testPool, tempDir)
    expect(second).toEqual({
      applied: [],
      skipped: [
        '0001_init.sql',
        '0002_auth.sql',
        '0003_audit_rls.sql',
        '0004_account_deletion.sql',
        '0005_files.sql',
        '0006_models.sql',
        '0007_chat.sql',
        '0008_budget_privacy_notifications.sql',
        '0009_knowledge_base_files.sql',
        '0010_kb_document_ingest.sql',
        '0011_kb_chunks_indexing.sql',
        '0012_chat_citations.sql',
        '0013_agents.sql',
        '0014_projects.sql',
        '0015_todos.sql',
        '0016_scheduled_tasks.sql',
        '0017_scheduled_task_custom_schedule.sql',
        '0018_tool_calls.sql',
        '0019_tool_mcp_resources.sql',
        '0020_message_tool_calls.sql',
        '0021_auth_password.sql',
        '0022_kb_document_parse_meta.sql',
        '0023_resource_versions.sql',
        '0024_kb_doc_folders.sql',
        '0025_kb_websites.sql',
      ],
    })
    const count = await testPool.query<{ total: string }>(
      'SELECT count(*)::text AS total FROM schema_migrations',
    )
    expect(count.rows[0]?.total).toBe('25')
  }, 30_000)

  it('backfills existing prompt versions and agent bindings when resource versioning is applied', async () => {
    const backfillDir = await mkdtemp(path.join(tmpdir(), 'agentstudio-backfill-'))
    const backfillSchema = `${schema}_backfill`
    const backfillPool = new Pool({
      connectionString: databaseUrl,
      max: 1,
      options: `-c search_path=${backfillSchema},public`,
    })
    try {
      await adminPool.query(`CREATE SCHEMA ${backfillSchema}`)
      for (const file of await readdir(sourceDir)) {
        if (file.endsWith('.sql') && file < '0023_resource_versions.sql') {
          await cp(path.join(sourceDir, file), path.join(backfillDir, file))
        }
      }
      const before = await runMigrations(backfillPool, backfillDir)
      expect(before.applied).toHaveLength(22)

      const user = await backfillPool.query<{ id: string }>(
        `INSERT INTO users (email, email_hash)
         VALUES ('backfill@example.test', decode(repeat('cd', 32), 'hex')) RETURNING id`,
      )
      const userId = user.rows[0]!.id
      const prompt = await backfillPool.query<{ id: string }>(
        `INSERT INTO resources (user_id, type, name, description, content, version)
         VALUES ($1, 'prompt', '存量模板', '旧说明', '旧正文', 4) RETURNING id`,
        [userId],
      )
      const promptId = prompt.rows[0]!.id
      const skill = await backfillPool.query<{ id: string }>(
        `INSERT INTO resources (user_id, type, name, content, version)
         VALUES ($1, 'skill', '存量技能', '技能正文', 2) RETURNING id`,
        [userId],
      )
      await backfillPool.query(
        `INSERT INTO agents (user_id, name, prompt_id) VALUES ($1, '已绑定智能体', $2)`,
        [userId, promptId],
      )
      await backfillPool.query(`INSERT INTO agents (user_id, name) VALUES ($1, '未绑定智能体')`, [
        userId,
      ])

      await cp(
        path.join(sourceDir, '0023_resource_versions.sql'),
        path.join(backfillDir, '0023_resource_versions.sql'),
      )
      const after = await runMigrations(backfillPool, backfillDir)
      expect(after.applied).toEqual(['0023_resource_versions.sql'])

      const versions = await backfillPool.query(
        `SELECT resource_id, version, name, description, content
         FROM resource_versions WHERE user_id = $1`,
        [userId],
      )
      expect(versions.rows).toEqual([
        {
          resource_id: promptId,
          version: 4,
          name: '存量模板',
          description: '旧说明',
          content: '旧正文',
        },
      ])
      const skillVersions = await backfillPool.query<{ total: string }>(
        `SELECT count(*)::text AS total FROM resource_versions WHERE resource_id = $1`,
        [skill.rows[0]!.id],
      )
      expect(skillVersions.rows[0]?.total).toBe('0')

      const bound = await backfillPool.query<{ prompt_version: number | null }>(
        `SELECT prompt_version FROM agents WHERE user_id = $1 AND name = '已绑定智能体'`,
        [userId],
      )
      expect(bound.rows[0]?.prompt_version).toBe(4)
      const unbound = await backfillPool.query<{ prompt_version: number | null }>(
        `SELECT prompt_version FROM agents WHERE user_id = $1 AND name = '未绑定智能体'`,
        [userId],
      )
      expect(unbound.rows[0]?.prompt_version).toBeNull()
    } finally {
      await backfillPool.end().catch(() => undefined)
      await adminPool
        .query(`DROP SCHEMA IF EXISTS ${backfillSchema} CASCADE`)
        .catch(() => undefined)
      await rm(backfillDir, { recursive: true, force: true })
    }
  }, 30_000)

  it('rejects a mutated migration after it was already applied', async () => {
    const driftedDir = await mkdtemp(path.join(tmpdir(), 'agentstudio-drift-'))
    const driftSchema = `${schema}_drift`
    const driftPool = new Pool({
      connectionString: databaseUrl,
      max: 1,
      options: `-c search_path=${driftSchema},public`,
    })
    try {
      await adminPool.query(`CREATE SCHEMA ${driftSchema}`)
      for (const file of await readdir(sourceDir)) {
        if (file.endsWith('.sql')) await cp(path.join(sourceDir, file), path.join(driftedDir, file))
      }
      const initial = await runMigrations(driftPool, driftedDir)
      expect(initial.applied).toHaveLength(25)

      await appendFile(path.join(driftedDir, '0002_auth.sql'), '\n-- checksum drift\n')
      await expect(runMigrations(driftPool, driftedDir)).rejects.toThrow(
        /checksum mismatch for 0002_auth\.sql/i,
      )
    } finally {
      await driftPool.end().catch(() => undefined)
      await adminPool.query(`DROP SCHEMA IF EXISTS ${driftSchema} CASCADE`).catch(() => undefined)
      await rm(driftedDir, { recursive: true, force: true })
    }
  }, 30_000)
})
