import { describe, expect, it } from 'vitest'
import {
  OutboundRequestError,
  OutboundUrlError,
  isBlockedIp,
  validateOutboundRedirect,
  validateOutboundUrl,
  type DnsLookupResult,
} from './outbound_url.js'

function resolver(records: DnsLookupResult[]) {
  return async () => records
}

async function expectReject(url: string, reason: string, records?: DnsLookupResult[]) {
  await expect(
    validateOutboundUrl(url, {
      dnsLookup: resolver(records ?? [{ address: '93.184.216.34', family: 4 }]),
    }),
  ).rejects.toMatchObject({ code: 'VALIDATION_ERROR', reason })
}

describe('outbound URL validation (AC-14)', () => {
  it('rejects non-HTTPS, IP literals, credentials, non-443 ports and queries', async () => {
    await expectReject('http://127.0.0.1', 'https_required')
    await expectReject('http://169.254.169.254', 'https_required')
    await expectReject('https://127.0.0.1', 'ip_literal')
    await expectReject('https://169.254.169.254', 'ip_literal')
    await expectReject('https://[::1]/v1', 'ip_literal')
    await expectReject('https://[::ffff:10.0.0.1]/v1', 'ip_literal')
    await expectReject('https://user:pass@api.example.com/v1', 'credentials_not_allowed')
    await expectReject('https://api.example.com:8443/v1', 'port_not_allowed')
    await expectReject('https://api.example.com/v1?key=abc', 'invalid_url')
    await expectReject('https://api.example.com/v1#frag', 'invalid_url')
  })

  it('rejects localhost and internal-looking hostnames', async () => {
    await expectReject('https://localhost/v1', 'internal_host')
    await expectReject('https://api.localhost/v1', 'internal_host')
    await expectReject('https://service.local/v1', 'internal_host')
    await expectReject('https://intranet/v1', 'internal_host')
  })

  it('rejects domains resolving to private, loopback, link-local, metadata or reserved IPs', async () => {
    await expectReject('https://private.example.com/v1', 'private_address', [
      { address: '10.1.2.3', family: 4 },
    ])
    await expectReject('https://loop.example.com/v1', 'private_address', [
      { address: '127.0.0.1', family: 4 },
    ])
    await expectReject('https://meta.example.com/v1', 'private_address', [
      { address: '169.254.169.254', family: 4 },
    ])
    await expectReject('https://v6.example.com/v1', 'private_address', [
      { address: 'fc00::1', family: 6 },
    ])
    await expectReject('https://v6loop.example.com/v1', 'private_address', [
      { address: '::1', family: 6 },
    ])
    await expectReject('https://mixed.example.com/v1', 'private_address', [
      { address: '93.184.216.34', family: 4 },
      { address: '192.168.1.5', family: 4 },
    ])
    await expectReject('https://mapped.example.com/v1', 'private_address', [
      { address: '::ffff:127.0.0.1', family: 6 },
    ])
  })

  it('rejects failed or empty DNS resolution', async () => {
    await expect(
      validateOutboundUrl('https://nx.example.com/v1', {
        dnsLookup: async () => {
          throw new Error('ENOTFOUND')
        },
      }),
    ).rejects.toMatchObject({ reason: 'dns_failed' })
    await expectReject('https://empty.example.com/v1', 'dns_failed', [])
  })

  it('accepts a public HTTPS URL on 443 and normalizes trailing slashes', async () => {
    const result = await validateOutboundUrl('https://api.example.com/v1///', {
      dnsLookup: resolver([
        { address: '93.184.216.34', family: 4 },
        { address: '2606:2800:220:1:248:1893:25c8:1946', family: 6 },
      ]),
    })
    expect(result.normalizedUrl).toBe('https://api.example.com/v1')
    expect(result.addresses).toHaveLength(2)
    const root = await validateOutboundUrl('https://api.example.com/', {
      dnsLookup: resolver([{ address: '1.1.1.1', family: 4 }]),
    })
    expect(root.normalizedUrl).toBe('https://api.example.com')
  })

  it('classifies blocked IP ranges accurately', () => {
    expect(isBlockedIp('0.0.0.0')).toBe(true)
    expect(isBlockedIp('100.64.0.1')).toBe(true)
    expect(isBlockedIp('172.16.0.1')).toBe(true)
    expect(isBlockedIp('192.0.2.10')).toBe(true)
    expect(isBlockedIp('198.18.0.1')).toBe(true)
    expect(isBlockedIp('240.0.0.1')).toBe(true)
    expect(isBlockedIp('fe80::1')).toBe(true)
    expect(isBlockedIp('2001:db8::1')).toBe(true)
    expect(isBlockedIp('93.184.216.34')).toBe(false)
    expect(isBlockedIp('2606:2800:220:1:248:1893:25c8:1946')).toBe(false)
    expect(new OutboundUrlError('VALIDATION_ERROR', 'x', 'y').code).toBe('VALIDATION_ERROR')
  })
})

describe('outbound request query and redirect guard', () => {
  it('allows query strings only for request URLs, never for configured base URLs', async () => {
    const resolver = async () => [{ address: '93.184.216.34', family: 4 as const }]
    await expect(
      validateOutboundUrl('https://api.example.com/search?q=hello', { dnsLookup: resolver }),
    ).rejects.toMatchObject({ reason: 'invalid_url' })
    const result = await validateOutboundUrl('https://api.example.com/search?q=hello', {
      dnsLookup: resolver,
      allowQuery: true,
    })
    expect(result.url.search).toBe('?q=hello')
    await expect(
      validateOutboundUrl('https://api.example.com/search?q=hello#frag', {
        dnsLookup: resolver,
        allowQuery: true,
      }),
    ).rejects.toMatchObject({ reason: 'invalid_url' })
  })

  it('re-validates same-origin redirects and rejects private/IP/cross-origin targets', async () => {
    const current = new URL('https://api.example.com/search?q=hello')
    await expect(
      validateOutboundRedirect(current, '/next?page=2', {
        allowQuery: true,
        dnsLookup: async () => [{ address: '93.184.216.34', family: 4 }],
      }),
    ).resolves.toMatchObject({ normalizedUrl: 'https://api.example.com/next' })
    await expect(
      validateOutboundRedirect(current, 'https://api.example.com/private', {
        dnsLookup: async () => [{ address: '10.0.0.8', family: 4 }],
      }),
    ).rejects.toMatchObject({ reason: 'private_address' })
    await expect(
      validateOutboundRedirect(current, 'https://api.example.com/meta', {
        dnsLookup: async () => [{ address: '169.254.169.254', family: 4 }],
      }),
    ).rejects.toMatchObject({ reason: 'private_address' })
    await expect(
      validateOutboundRedirect(current, 'https://169.254.169.254/latest/meta-data', {
        dnsLookup: async () => [{ address: '93.184.216.34', family: 4 }],
      }),
    ).rejects.toBeInstanceOf(OutboundRequestError)
    await expect(
      validateOutboundRedirect(current, 'https://api.example.com/loop', {
        dnsLookup: async () => [{ address: '127.0.0.1', family: 4 }],
      }),
    ).rejects.toMatchObject({ reason: 'private_address' })
  })
})
