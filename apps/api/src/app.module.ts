import { Controller, Get, Module } from '@nestjs/common'
import { SERVICE_NAME, healthResponseSchema } from '@agentstudio/contracts'

@Controller('v1')
export class HealthController {
  @Get('health')
  health() {
    return healthResponseSchema.parse({
      status: 'ok',
      service: SERVICE_NAME,
      version: '0.1.0',
      uptimeSeconds: process.uptime(),
    })
  }
}

@Module({ controllers: [HealthController] })
export class AppModule {}
