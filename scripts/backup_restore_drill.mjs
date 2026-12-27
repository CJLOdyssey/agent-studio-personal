#!/usr/bin/env node
// Self-contained local PostgreSQL PITR + S3 object restore rehearsal.
// This is a local rehearsal harness, not evidence from a pre-production or production environment.
import { execFileSync, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  appendFileSync,
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'

const ROOT = process.cwd()
const requireApi = createRequire(path.join(ROOT, 'apps/api/package.json'))
const requirePlatform = createRequire(path.join(ROOT, 'packages/platform/package.json'))
const { Client } = requireApi('pg')
const {
  S3Client,
  CreateBucketCommand,
  PutBucketVersioningCommand,
  PutObjectCommand,
  CopyObjectCommand,
  GetObjectCommand,
  DeleteObjectCommand,
  HeadObjectCommand,
} = requirePlatform('@aws-sdk/client-s3')

const args = new Set(process.argv.slice(2))
const outputIndex = process.argv.indexOf('--out')
const OUT = outputIndex > 0 ? process.argv[outputIndex + 1] : 'docs/m5_04_restore_drill_local.json'
const KEEP_TMP = args.has('--keep-tmp')
const PG_BIN =
  process.env.PG_BIN || '/home/user/.local/share/agentstudio/pgroot/usr/lib/postgresql/19/bin'
const MINIO_BIN = process.env.MINIO_BIN || '/home/user/.local/bin/minio'
const PG_LIB_DIR = process.env.PG_LIB_DIR || path.resolve(PG_BIN, '../../..', 'x86_64-linux-gnu')
const WORK = process.env.RESTORE_DRILL_WORK_DIR || '/tmp/agentstudio_restore_drill'
const SOURCE_PORT = Number(process.env.RESTORE_DRILL_SOURCE_PORT || 55439)
const RESTORE_PORT = Number(process.env.RESTORE_DRILL_RESTORE_PORT || 55440)
const MINIO_PORT = Number(process.env.RESTORE_DRILL_MINIO_PORT || 19000)
const MINIO_CONSOLE_PORT = Number(process.env.RESTORE_DRILL_MINIO_CONSOLE_PORT || 19001)
const TARGETS = { rpo_seconds: 15 * 60, rto_seconds: 4 * 60 * 60 }

const dirs = {
  source: path.join(WORK, 'pg_source'),
  restore: path.join(WORK, 'pg_restore'),
  base: path.join(WORK, 'pg_base'),
  archive: path.join(WORK, 'wal_archive'),
  sourceSocket: path.join(WORK, 'source_sock'),
  restoreSocket: path.join(WORK, 'restore_sock'),
  minioData: path.join(WORK, 'minio_data'),
  logs: path.join(WORK, 'logs'),
}

function log(message, extra = {}) {
  console.log(JSON.stringify({ at: new Date().toISOString(), message, ...extra }))
}

function pgBin(name) {
  return path.join(PG_BIN, name)
}

function run(command, commandArgs, options = {}) {
  const existingLibraryPath = options.env?.LD_LIBRARY_PATH ?? process.env.LD_LIBRARY_PATH
  return execFileSync(command, commandArgs, {
    encoding: 'utf8',
    maxBuffer: 20 * 1024 * 1024,
    ...options,
    env: {
      ...process.env,
      ...options.env,
      LD_LIBRARY_PATH: [PG_LIB_DIR, existingLibraryPath].filter(Boolean).join(':'),
    },
  })
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function sha256(buffer) {
  return createHash('sha256').update(buffer).digest('hex')
}

function waitForPort(port, timeoutMs = 30_000) {
  return fetch(`http://127.0.0.1:${port}/minio/health/live`, { signal: AbortSignal.timeout(1000) })
    .then((response) => response.ok)
    .catch(() => false)
}

async function queryValue(client, sql, params = []) {
  const result = await client.query(sql, params)
  return result.rows[0]
}

function stopPostgres(dataDir) {
  if (!existsSync(dataDir)) return
  try {
    run(pgBin('pg_ctl'), ['-D', dataDir, '-m', 'fast', '-w', 'stop'], { stdio: 'ignore' })
  } catch {
    try {
      run(pgBin('pg_ctl'), ['-D', dataDir, '-m', 'immediate', '-w', 'stop'], { stdio: 'ignore' })
    } catch {
      // Best-effort cleanup; startup and shutdown errors are checked in the main drill.
    }
  }
}

async function main() {
  if (!existsSync(pgBin('postgres')))
    throw new Error(`PostgreSQL binary not found: ${pgBin('postgres')}`)
  if (!existsSync(MINIO_BIN)) throw new Error(`MinIO binary not found: ${MINIO_BIN}`)
  if (SOURCE_PORT === RESTORE_PORT || SOURCE_PORT === MINIO_PORT || RESTORE_PORT === MINIO_PORT) {
    throw new Error('Drill ports must be distinct')
  }
  rmSync(WORK, { recursive: true, force: true })
  for (const dir of [
    dirs.archive,
    dirs.sourceSocket,
    dirs.restoreSocket,
    dirs.minioData,
    dirs.logs,
  ]) {
    mkdirSync(dir, { recursive: true })
  }

  const runId = `${Date.now()}-${Math.random().toString(16).slice(2, 8)}`
  const sourceBucket = `drill-source-${runId}`
  const backupBucket = `drill-backup-${runId}`
  const restoreBucket = `drill-restore-${runId}`
  const objectKey = `records/consistency-${runId}.txt`
  const objectPayloadV1 = `AgentStudio restore drill payload\nrun=${runId}\nstate=before-failure\n`
  const objectPayloadV2 = `AgentStudio restore drill payload\nrun=${runId}\nstate=after-restore-point\n`

  let minioProcess
  let sourceReady = false
  let restoreReady = false
  let sourceClient
  let restoreClient
  let s3

  try {
    const pgVersion = run(pgBin('postgres'), ['--version']).trim()
    const minioVersion = `${run(MINIO_BIN, ['--version']).split('\n')[0]}`.trim()

    run(pgBin('initdb'), [
      '-D',
      dirs.source,
      '-U',
      'postgres',
      '-A',
      'trust',
      '--no-locale',
      '-E',
      'UTF8',
    ])
    appendFileSync(
      path.join(dirs.source, 'postgresql.conf'),
      `\n# restore drill configuration\n` +
        `port = ${SOURCE_PORT}\n` +
        `listen_addresses = '127.0.0.1'\n` +
        `unix_socket_directories = '${dirs.sourceSocket}'\n` +
        `wal_level = replica\n` +
        `max_wal_senders = 4\n` +
        `wal_keep_size = '256MB'\n` +
        `archive_mode = on\n` +
        `archive_command = 'test ! -f "${dirs.archive}/%f" && cp "%p" "${dirs.archive}/%f"'\n` +
        `archive_timeout = 60\n` +
        `fsync = on\n`,
    )
    appendFileSync(
      path.join(dirs.source, 'pg_hba.conf'),
      `host replication all 127.0.0.1/32 trust\n`,
    )

    const minioLog = openSync(path.join(dirs.logs, 'minio.log'), 'a')
    minioProcess = spawn(
      MINIO_BIN,
      [
        'server',
        dirs.minioData,
        '--address',
        `127.0.0.1:${MINIO_PORT}`,
        '--console-address',
        `127.0.0.1:${MINIO_CONSOLE_PORT}`,
      ],
      {
        env: {
          ...process.env,
          MINIO_ROOT_USER: 'drilladmin',
          MINIO_ROOT_PASSWORD: 'drilladmin123',
          MINIO_BROWSER: 'off',
        },
        stdio: ['ignore', minioLog, minioLog],
      },
    )
    let minioUp = false
    for (let attempt = 0; attempt < 60; attempt += 1) {
      if (await waitForPort(MINIO_PORT)) {
        minioUp = true
        break
      }
      if (minioProcess.exitCode !== null) {
        throw new Error(
          `MinIO exited before becoming ready: ${readFileSync(path.join(dirs.logs, 'minio.log'), 'utf8').slice(-1000)}`,
        )
      }
      await sleep(250)
    }
    if (!minioUp) throw new Error('MinIO did not become ready within 15 seconds')

    s3 = new S3Client({
      endpoint: `http://127.0.0.1:${MINIO_PORT}`,
      region: 'us-east-1',
      forcePathStyle: true,
      credentials: { accessKeyId: 'drilladmin', secretAccessKey: 'drilladmin123' },
    })
    await s3.send(new CreateBucketCommand({ Bucket: sourceBucket }))
    await s3.send(new CreateBucketCommand({ Bucket: backupBucket }))
    await s3.send(new CreateBucketCommand({ Bucket: restoreBucket }))
    for (const bucket of [sourceBucket, backupBucket, restoreBucket]) {
      await s3.send(
        new PutBucketVersioningCommand({
          Bucket: bucket,
          VersioningConfiguration: { Status: 'Enabled' },
        }),
      )
    }

    run(pgBin('pg_ctl'), [
      '-D',
      dirs.source,
      '-l',
      path.join(dirs.logs, 'pg_source.log'),
      '-o',
      `-p ${SOURCE_PORT}`,
      '-w',
      'start',
    ])
    sourceReady = true
    sourceClient = new Client({
      host: '127.0.0.1',
      port: SOURCE_PORT,
      user: 'postgres',
      database: 'postgres',
    })
    await sourceClient.connect()
    await sourceClient.query(`
      CREATE TABLE restore_probe (
        id integer PRIMARY KEY,
        payload text NOT NULL,
        object_key text,
        object_sha256 text,
        recorded_at timestamptz NOT NULL
      )
    `)
    await sourceClient.query(
      `INSERT INTO restore_probe (id, payload, recorded_at) VALUES
         (1, 'baseline-row-1', clock_timestamp() - interval '2 seconds'),
         (2, 'baseline-row-2', clock_timestamp() - interval '1 second')`,
    )

    const baseBackupStarted = Date.now()
    run(pgBin('pg_basebackup'), [
      '-h',
      '127.0.0.1',
      '-p',
      String(SOURCE_PORT),
      '-U',
      'postgres',
      '-D',
      dirs.base,
      '-Fp',
      '-X',
      'stream',
      '-c',
      'fast',
    ])
    const baseBackupMs = Date.now() - baseBackupStarted

    const putResult = await s3.send(
      new PutObjectCommand({
        Bucket: sourceBucket,
        Key: objectKey,
        Body: Buffer.from(objectPayloadV1, 'utf8'),
        ContentType: 'text/plain; charset=utf-8',
      }),
    )
    const objectVersionId = putResult.VersionId ?? null
    const objectSha256 = sha256(Buffer.from(objectPayloadV1, 'utf8'))
    const objectRow = await queryValue(
      sourceClient,
      `INSERT INTO restore_probe (id, payload, object_key, object_sha256, recorded_at)
       VALUES (3, 'pre-target-object-row', $1, $2, clock_timestamp())
       RETURNING extract(epoch from recorded_at) * 1000 AS recorded_at_ms`,
      [objectKey, objectSha256],
    )

    const backupCopy = await s3.send(
      new CopyObjectCommand({
        Bucket: backupBucket,
        Key: objectKey,
        CopySource: encodeURIComponent(`${sourceBucket}/${objectKey}`),
      }),
    )
    const backupHead = await s3.send(
      new HeadObjectCommand({ Bucket: backupBucket, Key: objectKey }),
    )
    const backupBytes = Buffer.from(
      await (
        await s3.send(new GetObjectCommand({ Bucket: backupBucket, Key: objectKey }))
      ).Body.transformToByteArray(),
    )
    const backupSha256 = sha256(backupBytes)
    if (backupSha256 !== objectSha256)
      throw new Error('Object backup checksum mismatch before restore')

    const restorePoint = await queryValue(
      sourceClient,
      `SELECT pg_create_restore_point('restore_target') AS lsn, clock_timestamp() AS at`,
    )
    const walFile = await queryValue(sourceClient, `SELECT pg_walfile_name($1::pg_lsn) AS name`, [
      restorePoint.lsn,
    ])

    // Post-target object and database changes simulate writes that must not survive the restore.
    const putV2 = await s3.send(
      new PutObjectCommand({
        Bucket: sourceBucket,
        Key: objectKey,
        Body: Buffer.from(objectPayloadV2, 'utf8'),
        ContentType: 'text/plain; charset=utf-8',
      }),
    )
    await sourceClient.query(
      `UPDATE restore_probe SET payload = 'post-target-update-must-not-survive' WHERE id = 2`,
    )
    await sourceClient.query(
      `INSERT INTO restore_probe (id, payload, recorded_at)
       VALUES (4, 'post-target-row-must-not-survive', clock_timestamp())`,
    )
    const failureAtMs = Date.now()

    await sourceClient.query(`SELECT pg_switch_wal()`)
    const archiveTarget = path.join(dirs.archive, walFile.name)
    let archived = false
    for (let attempt = 0; attempt < 120; attempt += 1) {
      if (existsSync(archiveTarget) && statSync(archiveTarget).size > 0) {
        archived = true
        break
      }
      await sleep(250)
    }
    if (!archived) {
      const archiver = await sourceClient.query(`SELECT * FROM pg_stat_archiver`)
      throw new Error(`Required WAL segment was not archived: ${JSON.stringify(archiver.rows[0])}`)
    }
    await sourceClient.end()
    sourceClient = null

    stopPostgres(dirs.source)
    sourceReady = false

    const restoreStartedMs = Date.now()
    cpSync(dirs.base, dirs.restore, { recursive: true })
    writeFileSync(path.join(dirs.restore, 'recovery.signal'), '')
    appendFileSync(
      path.join(dirs.restore, 'postgresql.auto.conf'),
      `\n# restore drill recovery target\n` +
        `port = ${RESTORE_PORT}\n` +
        `unix_socket_directories = '${dirs.restoreSocket}'\n` +
        `archive_mode = off\n` +
        `restore_command = 'cp "${dirs.archive}/%f" "%p"'\n` +
        `recovery_target_name = 'restore_target'\n` +
        `recovery_target_action = 'promote'\n`,
    )
    run(pgBin('pg_ctl'), [
      '-D',
      dirs.restore,
      '-l',
      path.join(dirs.logs, 'pg_restore.log'),
      '-o',
      `-p ${RESTORE_PORT}`,
      '-w',
      'start',
    ])
    restoreReady = true
    restoreClient = new Client({
      host: '127.0.0.1',
      port: RESTORE_PORT,
      user: 'postgres',
      database: 'postgres',
    })
    await restoreClient.connect()

    let recovered = false
    for (let attempt = 0; attempt < 240; attempt += 1) {
      const state = await queryValue(restoreClient, `SELECT pg_is_in_recovery() AS in_recovery`)
      if (!state.in_recovery) {
        recovered = true
        break
      }
      await sleep(250)
    }
    if (!recovered) {
      throw new Error(
        `Restore did not reach promotion within 60 seconds: ${readFileSync(path.join(dirs.logs, 'pg_restore.log'), 'utf8').slice(-2000)}`,
      )
    }
    const databaseReadyMs = Date.now() - restoreStartedMs

    const rowsResult = await restoreClient.query(
      `SELECT id, payload, object_key, object_sha256, extract(epoch from recorded_at) * 1000 AS recorded_at_ms
       FROM restore_probe ORDER BY id`,
    )
    const rows = rowsResult.rows
    const ids = rows.map((row) => Number(row.id))
    const baselineRow = rows.find((row) => Number(row.id) === 2)
    const objectRowRestored = rows.find((row) => Number(row.id) === 3)
    const pointInTimeVerified =
      ids.join(',') === '1,2,3' &&
      baselineRow?.payload === 'baseline-row-2' &&
      Boolean(objectRowRestored) &&
      !ids.includes(4)
    if (!pointInTimeVerified)
      throw new Error(`Point-in-time row verification failed: ${JSON.stringify(rows)}`)
    const latestRecoveredAtMs = Math.max(...rows.map((row) => Number(row.recorded_at_ms)))
    const rpoMs = Math.max(0, failureAtMs - latestRecoveredAtMs)

    // Simulate loss of the current source object, then restore it from the backup bucket into a restore bucket.
    const objectRestoreStarted = Date.now()
    await s3.send(new DeleteObjectCommand({ Bucket: sourceBucket, Key: objectKey }))
    let sourceCurrentUnavailable = false
    try {
      await s3.send(new GetObjectCommand({ Bucket: sourceBucket, Key: objectKey }))
    } catch (error) {
      const status = error?.$metadata?.httpStatusCode
      sourceCurrentUnavailable = status === 404 || error?.name === 'NoSuchKey'
    }
    if (!sourceCurrentUnavailable)
      throw new Error('Deleted source object is still readable without a version id')
    await s3.send(
      new CopyObjectCommand({
        Bucket: restoreBucket,
        Key: objectKey,
        CopySource: encodeURIComponent(`${backupBucket}/${objectKey}`),
      }),
    )
    const restoredObject = await s3.send(
      new GetObjectCommand({ Bucket: restoreBucket, Key: objectKey }),
    )
    const restoredBytes = Buffer.from(await restoredObject.Body.transformToByteArray())
    const restoredSha256 = sha256(restoredBytes)
    const objectRestoreMs = Date.now() - objectRestoreStarted
    const objectMatchesBackup = restoredSha256 === backupSha256
    const objectMatchesDatabase = restoredSha256 === objectRowRestored?.object_sha256
    if (
      !objectMatchesBackup ||
      !objectMatchesDatabase ||
      objectRowRestored?.object_key !== objectKey
    ) {
      throw new Error('Restored object checksum or database reference mismatch')
    }

    const verifiedAtMs = Date.now()
    const result = {
      schema: 'agentstudio.restore_drill.local.v1',
      generated_at: new Date().toISOString(),
      mode: 'local_rehearsal',
      staging_evidence: false,
      acceptance_gate_satisfied: false,
      environment: {
        postgres_version: pgVersion,
        minio_version: minioVersion,
        isolation:
          'dedicated temporary PostgreSQL cluster and temporary MinIO server under the drill work directory',
        ports: { source_postgres: SOURCE_PORT, restore_postgres: RESTORE_PORT, minio: MINIO_PORT },
      },
      database_restore: {
        mechanism: 'PostgreSQL base backup + archived WAL + named restore point',
        base_backup_ms: baseBackupMs,
        restore_point_name: 'restore_target',
        restore_point_lsn: String(restorePoint.lsn),
        archived_wal_file: walFile.name,
        recovery_target_hit: pointInTimeVerified,
        recovered_row_ids: ids,
        latest_recovered_at: new Date(latestRecoveredAtMs).toISOString(),
        simulated_failure_at: new Date(failureAtMs).toISOString(),
        rpo_ms: rpoMs,
        rpo_seconds: Math.round((rpoMs / 1000) * 1000) / 1000,
        restore_started_at: new Date(restoreStartedMs).toISOString(),
        database_ready_at: new Date(restoreStartedMs + databaseReadyMs).toISOString(),
        database_ready_ms: databaseReadyMs,
        rto_ms: databaseReadyMs,
        rto_seconds: Math.round((databaseReadyMs / 1000) * 1000) / 1000,
        verified_at: new Date(verifiedAtMs).toISOString(),
        verified_rto_ms: verifiedAtMs - restoreStartedMs,
        post_target_row_excluded: !ids.includes(4),
        post_target_update_excluded: baselineRow?.payload === 'baseline-row-2',
        targets: TARGETS,
        rpo_within_target: rpoMs <= TARGETS.rpo_seconds * 1000,
        rto_within_target: databaseReadyMs <= TARGETS.rto_seconds * 1000,
      },
      object_restore: {
        versioning_enabled: true,
        source_bucket: sourceBucket,
        backup_bucket: backupBucket,
        restore_bucket: restoreBucket,
        object_key: objectKey,
        source_version_id: objectVersionId,
        pre_target_version_id: putV2.VersionId ?? null,
        backup_version_id: backupCopy.VersionId ?? backupHead.VersionId ?? null,
        source_sha256: objectSha256,
        backup_sha256: backupSha256,
        restored_sha256: restoredSha256,
        pre_target_version_id_not_restored: putV2.VersionId !== objectVersionId,
        source_current_unavailable_after_delete: sourceCurrentUnavailable,
        restored_matches_backup: objectMatchesBackup,
        restored_matches_database_reference: objectMatchesDatabase,
        restore_ms: objectRestoreMs,
      },
      checks: {
        database_point_in_time_verified: pointInTimeVerified,
        database_targets_met:
          rpoMs <= TARGETS.rpo_seconds * 1000 && databaseReadyMs <= TARGETS.rto_seconds * 1000,
        object_restore_verified: objectMatchesBackup && objectMatchesDatabase,
      },
      limitations: [
        'Executed on an isolated local PostgreSQL 19 cluster and local MinIO instance, not on the pre-production or production managed environment.',
        'Object backup used a versioned-bucket copy after the snapshot; production requires cross-zone redundancy, lifecycle policy, and backup account isolation evidence.',
        'Measured RPO reflects transactions committed after the named restore point being excluded; production RPO also depends on continuous WAL archive lag and managed backup retention.',
        'This rehearsal does not satisfy the pre-production recovery acceptance gate and does not establish a production RTO/RPO sign-off.',
      ],
      overall_local_passed: true,
      completed_at: new Date().toISOString(),
    }
    const outPath = path.resolve(ROOT, OUT)
    mkdirSync(path.dirname(outPath), { recursive: true })
    writeFileSync(outPath, `${JSON.stringify(result, null, 2)}\n`)
    log('restore drill passed', {
      output: OUT,
      rto_seconds: result.database_restore.rto_seconds,
      rpo_seconds: result.database_restore.rpo_seconds,
      database_ready_ms: result.database_restore.database_ready_ms,
      object_restore_ms: result.object_restore.restore_ms,
      recovered_row_ids: ids,
    })
  } finally {
    try {
      if (sourceClient) await sourceClient.end()
    } catch {}
    try {
      if (restoreClient) await restoreClient.end()
    } catch {}
    try {
      if (s3) s3.destroy()
    } catch {}
    if (restoreReady) stopPostgres(dirs.restore)
    if (sourceReady) stopPostgres(dirs.source)
    if (minioProcess && minioProcess.exitCode === null) {
      minioProcess.kill('SIGTERM')
      await new Promise((resolve) => {
        const timer = setTimeout(resolve, 3000)
        minioProcess.once('exit', () => {
          clearTimeout(timer)
          resolve()
        })
      })
      if (minioProcess.exitCode === null) minioProcess.kill('SIGKILL')
    }
    if (!KEEP_TMP) rmSync(WORK, { recursive: true, force: true })
  }
}

main().catch((error) => {
  console.error(error)
  const logPaths = [path.join(dirs.logs, 'pg_source.log'), path.join(dirs.logs, 'pg_restore.log')]
  for (const file of logPaths) {
    if (existsSync(file))
      console.error(`--- ${file} ---\n${readFileSync(file, 'utf8').slice(-3000)}`)
  }
  process.exitCode = 1
})
