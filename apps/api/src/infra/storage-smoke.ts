import { randomUUID } from 'node:crypto'
import { loadConfig } from '@agentstudio/platform'
import { ObjectStorage } from './object-storage.js'

async function main(): Promise<void> {
  const config = loadConfig()
  const storage = new ObjectStorage({
    endpoint: config.S3_ENDPOINT,
    bucket: config.S3_BUCKET,
    region: config.S3_REGION,
    forcePathStyle: config.S3_FORCE_PATH_STYLE,
    accessKeyId: config.S3_ACCESS_KEY_ID,
    secretAccessKey: config.S3_SECRET_ACCESS_KEY,
  })
  await storage.ensureBucket()
  const key = `m1-03/${randomUUID()}.txt`
  const expected = `object-storage-smoke-${Date.now()}`
  await storage.putText(key, expected)
  const actual = await storage.getText(key)
  if (actual !== expected) throw new Error('object roundtrip mismatch')
  const url = await storage.presignedGetUrl(key, 300)
  const res = await fetch(url)
  const viaUrl = await res.text()
  if (!res.ok || viaUrl !== expected) throw new Error('presigned URL roundtrip failed')
  await storage.deleteObject(key)
  // eslint-disable-next-line no-console
  console.log(
    JSON.stringify({ ok: true, bucket: storage.bucket, roundtrip: true, presigned: true }),
  )
}

main().catch((err: unknown) => {
  // eslint-disable-next-line no-console
  console.error(err instanceof Error ? err.message : 'storage smoke failed')
  process.exitCode = 1
})
