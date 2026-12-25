import { describe, expect, it } from 'vitest'
import {
  ARCHIVE_DANGEROUS_KEYS,
  AUDIT_RANGE_DAYS,
  auditRangeExceedsRetention,
  dataJobQueueJobId,
  escapeLikePattern,
  isAllowedArchiveEntry,
} from './data_rights.js'

const uuid = '11111111-1111-4111-8111-11111111111a'
const otherUuid = '22222222-2222-4222-8222-22222222222b'

describe('audit retention ranges', () => {
  it('rejects ranges longer than the effective retention window', () => {
    expect(AUDIT_RANGE_DAYS['365d']).toBe(365)
    expect(auditRangeExceedsRetention('180d')).toBe(false)
    expect(auditRangeExceedsRetention('365d')).toBe(true)
    expect(auditRangeExceedsRetention('365d', 365)).toBe(false)
    expect(auditRangeExceedsRetention('90d', 90)).toBe(false)
    expect(auditRangeExceedsRetention('180d', 90)).toBe(true)
  })
})

describe('backup archive entry allowlist', () => {
  it('accepts only fixed manifest names and uuid-shaped conversations, artifacts and KB files', () => {
    const allowed = [
      'manifest.json',
      'settings.json',
      'knowledge_bases.json',
      `conversations/${uuid}.json`,
      `artifacts/${uuid}.md`,
      `knowledge_bases/${uuid}.json`,
      `knowledge_bases/${uuid}/files/${otherUuid}.pdf`,
      `knowledge_bases/${uuid}/files/${otherUuid}`,
    ]
    for (const name of allowed) expect(isAllowedArchiveEntry(name), name).toBe(true)
  })

  it('rejects traversal, absolute paths, oversized extensions and unexpected folders', () => {
    const rejected = [
      '',
      '../manifest.json',
      'conversations/../settings.json',
      'conversations//etc/passwd',
      `/conversations/${uuid}.json`,
      `conversations/${uuid}.json/extra`,
      `conversations/${uuid.toUpperCase()}.json`,
      `artifacts/${uuid}.txt`,
      `knowledge_bases/${uuid}/files/${otherUuid}.toolongextensionx`,
      `knowledge_bases/${uuid}/files/notes.pdf`,
      'other.json',
    ]
    for (const name of rejected) expect(isAllowedArchiveEntry(name), name).toBe(false)
  })

  it('declares credential-shaped fields as dangerous backup keys', () => {
    expect(ARCHIVE_DANGEROUS_KEYS).toEqual(
      expect.arrayContaining([
        'api_key',
        'secret',
        'client_secret',
        'access_token',
        'refresh_token',
        'password',
        'credential',
        'authorization',
      ]),
    )
  })
})

describe('literal LIKE matching', () => {
  it('escapes backslash, percent and underscore so user input cannot become a wildcard', () => {
    expect(escapeLikePattern('100%_done\\now')).toBe('100\\%\\_done\\\\now')
    expect(escapeLikePattern('plain')).toBe('plain')
    expect(escapeLikePattern('%%%')).toBe('\\%\\%\\%')
  })
})

describe('data job queue id', () => {
  it('includes attempt number so retries get distinct BullMQ job ids', () => {
    expect(dataJobQueueJobId('job-1', 1)).toBe('job-1-a1')
    expect(dataJobQueueJobId('job-1', 1)).not.toBe(dataJobQueueJobId('job-1', 2))
  })
})
