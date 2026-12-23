import { createWriteStream } from 'node:fs'
import { stat } from 'node:fs/promises'
import type { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import {
  CreateBucketCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  HeadBucketCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3'
import { getSignedUrl } from '@aws-sdk/s3-request-presigner'

export interface ObjectStorageConfig {
  endpoint: string
  bucket: string
  region: string
  forcePathStyle: boolean
  accessKeyId: string
  secretAccessKey: string
}

export class ObjectStorage {
  private readonly client: S3Client
  readonly bucket: string

  constructor(config: ObjectStorageConfig) {
    this.bucket = config.bucket
    this.client = new S3Client({
      endpoint: config.endpoint,
      region: config.region,
      forcePathStyle: config.forcePathStyle,
      credentials: {
        accessKeyId: config.accessKeyId,
        secretAccessKey: config.secretAccessKey,
      },
    })
  }

  async ensureBucket(): Promise<void> {
    try {
      await this.client.send(new HeadBucketCommand({ Bucket: this.bucket }))
    } catch (err) {
      const status = (err as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode
      if (status !== 404) throw err
      try {
        await this.client.send(new CreateBucketCommand({ Bucket: this.bucket }))
      } catch (createErr) {
        const createStatus = (createErr as { $metadata?: { httpStatusCode?: number } }).$metadata
          ?.httpStatusCode
        const createName = (createErr as { name?: string }).name
        if (createName !== 'BucketAlreadyOwnedByYou' && createStatus !== 409) throw createErr
        await this.client.send(new HeadBucketCommand({ Bucket: this.bucket }))
      }
    }
  }

  async headBucket(): Promise<void> {
    await this.client.send(new HeadBucketCommand({ Bucket: this.bucket }))
  }

  async putText(
    key: string,
    body: string,
    contentType = 'text/plain; charset=utf-8',
  ): Promise<void> {
    await this.putBytes(key, Buffer.from(body, 'utf8'), contentType)
  }

  async getText(key: string): Promise<string> {
    const bytes = await this.getBytes(key)
    return bytes.toString('utf8')
  }

  async putBytes(key: string, body: Uint8Array, contentType: string): Promise<void> {
    await this.client.send(
      new PutObjectCommand({
        Bucket: this.bucket,
        Key: key,
        Body: body,
        ContentType: contentType,
      }),
    )
  }

  async putStream(
    key: string,
    body: Readable,
    contentType: string,
    contentLength: number,
  ): Promise<void> {
    await this.client.send(
      new PutObjectCommand({
        Bucket: this.bucket,
        Key: key,
        Body: body,
        ContentType: contentType,
        ContentLength: contentLength,
      }),
    )
  }

  async getBytes(key: string): Promise<Buffer> {
    const response = await this.client.send(new GetObjectCommand({ Bucket: this.bucket, Key: key }))
    if (!response.Body) throw new Error('Object body is empty')
    const bytes = await response.Body.transformToByteArray()
    return Buffer.from(bytes)
  }

  async downloadToFile(key: string, destination: string): Promise<number> {
    const response = await this.client.send(new GetObjectCommand({ Bucket: this.bucket, Key: key }))
    if (!response.Body) throw new Error('Object body is empty')
    await pipeline(
      response.Body as unknown as Readable,
      createWriteStream(destination, { mode: 0o600 }),
    )
    const info = await stat(destination)
    return info.size
  }

  async deleteObject(key: string): Promise<void> {
    await this.client.send(new DeleteObjectCommand({ Bucket: this.bucket, Key: key }))
  }

  async presignedGetUrl(key: string, expiresInSeconds = 300): Promise<string> {
    const ttl = Math.min(Math.max(expiresInSeconds, 1), 600)
    return getSignedUrl(this.client, new GetObjectCommand({ Bucket: this.bucket, Key: key }), {
      expiresIn: ttl,
    })
  }
}
