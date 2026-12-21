import type { AppConfig } from '@agentstudio/platform'

export interface KmsCheckResult {
  ok: boolean
}

export async function checkKms(config: AppConfig): Promise<KmsCheckResult> {
  const base = config.VAULT_ADDR.replace(/\/+$/, '')
  const url = `${base}/v1/transit/keys/${encodeURIComponent(config.KMS_KEY_ID)}`
  const response = await fetch(url, {
    headers: { 'X-Vault-Token': config.VAULT_TOKEN },
    signal: AbortSignal.timeout(3000),
  })
  if (!response.ok) return { ok: false }
  const body = (await response.json()) as { data?: { name?: string } }
  return { ok: body.data?.name === config.KMS_KEY_ID }
}
