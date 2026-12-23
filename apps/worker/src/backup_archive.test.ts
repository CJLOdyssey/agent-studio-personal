import { describe, expect, it } from 'vitest'
import { ZipFile } from 'yazl'
import {
  ArchiveValidationError,
  buildExportArchive,
  DEFAULT_ARCHIVE_LIMITS,
  parseBackupArchive,
  readSafeZipEntries,
} from './backup_archive.js'
import { auditRowsToCsv, usageRowsToCsv } from './data_jobs.js'

const CRC_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let n = 0; n < 256; n += 1) {
    let c = n
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    table[n] = c >>> 0
  }
  return table
})()

function crc32(buffer: Buffer): number {
  let crc = 0xffffffff
  for (const byte of buffer) crc = CRC_TABLE[(crc ^ byte) & 0xff]! ^ (crc >>> 8)
  return (crc ^ 0xffffffff) >>> 0
}

interface RawZipEntry {
  name: string
  data: Buffer
  flags?: number
  externalAttributes?: number
}

function makeStoredZip(entries: RawZipEntry[]): Buffer {
  const chunks: Buffer[] = []
  const central: Buffer[] = []
  let offset = 0
  for (const entry of entries) {
    const name = Buffer.from(entry.name, 'utf8')
    const crc = crc32(entry.data)
    const encrypted = ((entry.flags ?? 0) & 0x1) !== 0
    const payload = encrypted ? Buffer.concat([Buffer.alloc(12), entry.data]) : entry.data
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt16LE(entry.flags ?? 0, 6)
    local.writeUInt16LE(0, 8)
    local.writeUInt16LE(0, 10)
    local.writeUInt16LE(0, 12)
    local.writeUInt32LE(crc, 14)
    local.writeUInt32LE(payload.length, 18)
    local.writeUInt32LE(entry.data.length, 22)
    local.writeUInt16LE(name.length, 26)
    local.writeUInt16LE(0, 28)
    chunks.push(local, name, payload)

    const cd = Buffer.alloc(46)
    cd.writeUInt32LE(0x02014b50, 0)
    cd.writeUInt16LE((3 << 8) | 20, 4)
    cd.writeUInt16LE(20, 6)
    cd.writeUInt16LE(entry.flags ?? 0, 8)
    cd.writeUInt16LE(0, 10)
    cd.writeUInt16LE(0, 12)
    cd.writeUInt16LE(0, 14)
    cd.writeUInt32LE(crc, 16)
    cd.writeUInt32LE(payload.length, 20)
    cd.writeUInt32LE(entry.data.length, 24)
    cd.writeUInt16LE(name.length, 28)
    cd.writeUInt16LE(0, 30)
    cd.writeUInt16LE(0, 32)
    cd.writeUInt16LE(0, 34)
    cd.writeUInt16LE(0, 36)
    cd.writeUInt32LE(entry.externalAttributes ?? 0, 38)
    cd.writeUInt32LE(offset, 42)
    central.push(cd, name)
    offset += local.length + name.length + payload.length
  }
  const centralBuffer = Buffer.concat(central)
  const eocd = Buffer.alloc(22)
  eocd.writeUInt32LE(0x06054b50, 0)
  eocd.writeUInt16LE(0, 4)
  eocd.writeUInt16LE(0, 6)
  eocd.writeUInt16LE(entries.length, 8)
  eocd.writeUInt16LE(entries.length, 10)
  eocd.writeUInt32LE(centralBuffer.length, 12)
  eocd.writeUInt32LE(offset, 16)
  eocd.writeUInt16LE(0, 20)
  return Buffer.concat([...chunks, centralBuffer, eocd])
}

function manifest(overrides: Record<string, unknown> = {}) {
  return {
    product: 'agentstudio',
    schema_version: 1,
    bundle_id: '0193c2f0-0000-7000-8000-000000000001',
    exported_at: new Date().toISOString(),
    counts: { account: 0, memories: 0 },
    ...overrides,
  }
}

function jsonBuffer(value: unknown): Buffer {
  return Buffer.from(JSON.stringify(value), 'utf8')
}

async function expectArchiveError(
  buffer: Buffer,
  code: string,
  limits = DEFAULT_ARCHIVE_LIMITS,
): Promise<void> {
  await expect(parseBackupArchive(buffer, limits)).rejects.toMatchObject({
    name: 'ArchiveValidationError',
    code,
  })
}

describe('backup archive validation', () => {
  it('builds an export archive without secrets and parses it back', async () => {
    const built = await buildExportArchive({
      exportedAt: new Date('2026-12-21T08:00:00.000Z'),
      account: {
        status: 'active',
        created_at: '2026-12-01T00:00:00.000Z',
        deletion_due_at: null,
        terms_version: '2026-12-01',
        privacy_version: '2026-12-01',
        ai_notice_version: '2026-12-01',
      },
      memories: [
        {
          id: '0193c2f0-0000-7000-8000-000000000002',
          content: '喜欢简洁的界面',
          created_at: '2026-12-20T00:00:00.000Z',
        },
      ],
    })
    const entries = await readSafeZipEntries(built.buffer)
    expect(entries.map((entry) => entry.name)).toEqual([
      'manifest.json',
      'account.json',
      'memories.json',
    ])
    const allText = Buffer.concat(entries.map((entry) => entry.data)).toString('utf8')
    expect(allText).not.toContain('@')
    expect(allText).not.toContain('email')
    expect(allText).not.toContain('api_key')
    const exportedManifest = JSON.parse(
      entries.find((entry) => entry.name === 'manifest.json')!.data.toString('utf8'),
    ) as { excluded: string[] }
    expect(exportedManifest.excluded).toEqual(
      expect.arrayContaining([
        'provider_credentials',
        'tool_mcp_credentials',
        'refresh_token_hashes',
      ]),
    )
    const parsed = await parseBackupArchive(built.buffer)
    expect(parsed.manifest.counts).toEqual({ account: 1, memories: 1 })
    expect(parsed.memories).toEqual([{ content: '喜欢简洁的界面' }])
    expect(built.sha256).toMatch(/^[0-9a-f]{64}$/)
  })

  it('rejects traversal, absolute, backslash, symlink, encrypted and directory entries', async () => {
    const m = jsonBuffer(manifest())
    await expectArchiveError(
      makeStoredZip([{ name: '../evil.json', data: m }]),
      'IMPORT_UNSAFE_ARCHIVE',
    )
    await expectArchiveError(
      makeStoredZip([{ name: '/etc/passwd', data: m }]),
      'IMPORT_UNSAFE_ARCHIVE',
    )
    await expectArchiveError(
      makeStoredZip([{ name: 'dir\\evil.json', data: m }]),
      'IMPORT_UNSAFE_ARCHIVE',
    )
    await expectArchiveError(
      makeStoredZip([
        { name: 'manifest.json', data: m, externalAttributes: (0o120777 << 16) >>> 0 },
      ]),
      'IMPORT_UNSAFE_ARCHIVE',
    )
    await expectArchiveError(
      makeStoredZip([{ name: 'manifest.json', data: m, flags: 0x1 }]),
      'IMPORT_UNSAFE_ARCHIVE',
    )
    await expectArchiveError(
      makeStoredZip([{ name: 'manifest.json/', data: Buffer.alloc(0) }]),
      'IMPORT_UNSAFE_ARCHIVE',
    )
  })

  it('rejects unexpected entries, duplicate entries, bad JSON and unsupported versions', async () => {
    const m = jsonBuffer(manifest())
    await expectArchiveError(
      makeStoredZip([
        { name: 'manifest.json', data: m },
        { name: 'unexpected.json', data: jsonBuffer({ theme: 'light' }) },
      ]),
      'IMPORT_UNEXPECTED_ENTRY',
    )
    await expectArchiveError(
      makeStoredZip([
        { name: 'manifest.json', data: m },
        { name: 'manifest.json', data: m },
      ]),
      'IMPORT_INVALID_ARCHIVE',
    )
    await expectArchiveError(
      makeStoredZip([{ name: 'manifest.json', data: Buffer.from('{bad') }]),
      'IMPORT_INVALID_MANIFEST',
    )
    await expectArchiveError(
      makeStoredZip([{ name: 'manifest.json', data: jsonBuffer(manifest({ schema_version: 2 })) }]),
      'IMPORT_UNSUPPORTED_VERSION',
    )
    await expectArchiveError(
      makeStoredZip([{ name: 'memories.json', data: jsonBuffer({ items: [] }) }]),
      'IMPORT_INVALID_MANIFEST',
    )
  })

  it('rejects prototype-pollution keys, credential fields and script payloads', async () => {
    const protoManifest = Buffer.from(
      '{"product":"agentstudio","schema_version":1,"bundle_id":"0193c2f0-0000-7000-8000-000000000001","exported_at":"2026-12-21T00:00:00.000Z","counts":{"account":0,"memories":0},"__proto__":{"polluted":true}}',
    )
    await expectArchiveError(
      makeStoredZip([{ name: 'manifest.json', data: protoManifest }]),
      'IMPORT_DANGEROUS_CONTENT',
    )
    await expectArchiveError(
      makeStoredZip([
        {
          name: 'manifest.json',
          data: jsonBuffer(manifest({ counts: { account: 1, memories: 0 }, api_key: 'x' })),
        },
      ]),
      'IMPORT_DANGEROUS_CONTENT',
    )
    await expectArchiveError(
      makeStoredZip([
        {
          name: 'manifest.json',
          data: jsonBuffer(manifest({ counts: { account: 0, memories: 1 } })),
        },
        {
          name: 'memories.json',
          data: jsonBuffer({
            schema_version: 1,
            items: [{ content: '<script>alert(1)</script>' }],
          }),
        },
      ]),
      'IMPORT_DANGEROUS_CONTENT',
    )
  })

  it('locks production archive size, file count and ratio ceilings', () => {
    expect(DEFAULT_ARCHIVE_LIMITS).toEqual({
      maxTotalBytes: 200 * 1024 * 1024,
      maxFileBytes: 50 * 1024 * 1024,
      maxFiles: 2000,
      maxCompressionRatio: 100,
      ratioCheckThresholdBytes: 1024 * 1024,
    })
  })

  it('enforces file count, per-file, total and compression ratio limits', async () => {
    const built = await buildExportArchive({
      exportedAt: new Date('2026-12-21T08:00:00.000Z'),
      account: { status: 'active', created_at: '2026-12-01T00:00:00.000Z' },
      memories: [],
    })
    await expectArchiveError(built.buffer, 'IMPORT_TOO_MANY_FILES', {
      ...DEFAULT_ARCHIVE_LIMITS,
      maxFiles: 1,
    })
    await expectArchiveError(built.buffer, 'IMPORT_ARCHIVE_TOO_LARGE', {
      ...DEFAULT_ARCHIVE_LIMITS,
      maxFileBytes: 10,
    })
    await expectArchiveError(built.buffer, 'IMPORT_ARCHIVE_TOO_LARGE', {
      ...DEFAULT_ARCHIVE_LIMITS,
      maxTotalBytes: 10,
    })

    const huge = Buffer.alloc(2 * 1024 * 1024, 0x61)
    const zip = new ZipFile()
    zip.addBuffer(jsonBuffer(manifest({ counts: { account: 0, memories: 1 } })), 'manifest.json')
    zip.addBuffer(
      Buffer.from(JSON.stringify({ schema_version: 1, items: [{ content: 'x' }] })),
      'memories.json',
    )
    zip.addBuffer(huge, 'account.json')
    const buffer = await new Promise<Buffer>((resolve, reject) => {
      const chunks: Buffer[] = []
      zip.outputStream.on('data', (chunk: Buffer) => chunks.push(chunk))
      zip.outputStream.on('error', reject)
      zip.outputStream.on('end', () => resolve(Buffer.concat(chunks)))
      zip.end()
    })
    await expectArchiveError(buffer, 'IMPORT_COMPRESSION_RATIO')
  })

  it('rejects invalid zip buffers and overly deep JSON structures', async () => {
    await expectArchiveError(Buffer.from('not a zip'), 'IMPORT_INVALID_ARCHIVE')
    let nested: unknown = 1
    for (let i = 0; i < 60; i += 1) nested = { child: nested }
    await expectArchiveError(
      makeStoredZip([{ name: 'manifest.json', data: jsonBuffer(manifest({ nested })) }]),
      'IMPORT_DANGEROUS_CONTENT',
    )
    expect(ArchiveValidationError).toBeDefined()
  })

  it('escapes csv cells against formula injection and quotes', () => {
    const csv = auditRowsToCsv([
      {
        id: '0193c2f0-0000-7000-8000-000000000009',
        ts: new Date('2026-12-21T08:00:00.000Z'),
        category: '安全',
        action: 'test_action',
        target: '=1+1',
        result: 'success',
        request_id: 'req-1',
        metadata: { note: 'a,"b"\n=c' },
      },
    ]).toString('utf8')
    const lines = csv.trimEnd().split('\n')
    expect(lines[0]).toBe('id,ts,category,action,target,result,request_id,metadata')
    expect(lines[1]).toContain("'=1+1")
    expect(csv).toContain('"{""note"":""a,\\""b\\""\\n=c""}"')
  })

  it('exports usage events to csv with formula protection and stable columns', () => {
    const csv = usageRowsToCsv([
      {
        ts: new Date('2026-12-24T08:00:00.000Z'),
        model_id: '0193c2f0-0000-7000-8000-000000000010',
        model_name: '=model-name',
        provider_name: '自定义供应商',
        source: 'chat',
        agent_id: null,
        task_id: null,
        conversation_id: '0193c2f0-0000-7000-8000-000000000011',
        input_tokens: 120,
        output_tokens: 45,
        calls: 1,
        usage_estimated: true,
        cost_estimate: '0.0021',
        status: 'succeeded',
      },
    ]).toString('utf8')
    const lines = csv.trimEnd().split('\n')
    expect(lines[0]).toBe(
      'ts,model_id,model_name,provider_name,source,agent_id,task_id,conversation_id,input_tokens,output_tokens,calls,usage_estimated,cost_estimate,status',
    )
    expect(lines[1]).toContain("'=model-name")
    expect(lines[1]).toContain(',120,45,1,true,0.0021,succeeded')
  })
})
