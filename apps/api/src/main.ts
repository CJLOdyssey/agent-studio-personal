import 'reflect-metadata'
import { NestFactory } from '@nestjs/core'
import { FastifyAdapter } from '@nestjs/platform-fastify'
import type { NestFastifyApplication } from '@nestjs/platform-fastify'
import { AppModule } from './app.module.js'

export async function createApp(): Promise<NestFastifyApplication> {
  const app = await NestFactory.create<NestFastifyApplication>(AppModule, new FastifyAdapter())
  app.setGlobalPrefix('v1')
  await app.init()
  return app
}

async function bootstrap(): Promise<void> {
  const app = await createApp()
  const port = Number(process.env['PORT'] ?? 8080)
  await app.listen(port, '0.0.0.0')
  // eslint-disable-next-line no-console
  console.log(`agentstudio-api listening on :${port}`)
}

if (process.env['AGENTSTUDIO_BOOTSTRAP'] !== '0') {
  bootstrap().catch((err: unknown) => {
    // eslint-disable-next-line no-console
    console.error(err)
    process.exitCode = 1
  })
}
