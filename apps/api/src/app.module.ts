import { Controller, Get, Inject, Module, Res } from '@nestjs/common'
import type { DynamicModule } from '@nestjs/common'
import type { FastifyReply } from 'fastify'
import type { HealthService } from './infra/health.service.js'
import { AUTH_SERVICE, AuthController } from './auth/auth.controller.js'
import type { AuthService } from './auth/auth.service.js'
import { ACCOUNT_SERVICE, AccountController } from './account/account_controller.js'
import type { AccountService } from './account/account_service.js'
import { MEMORIES_SERVICE, MemoriesController } from './memories/memories.controller.js'
import type { MemoriesService } from './memories/memories.service.js'

export const HEALTH_SERVICE = 'HEALTH_SERVICE'

@Controller('health')
export class HealthController {
  constructor(@Inject(HEALTH_SERVICE) private readonly health: HealthService) {}

  @Get('live')
  live() {
    return this.health.live()
  }

  @Get('ready')
  async ready(@Res({ passthrough: true }) reply: FastifyReply) {
    const result = await this.health.ready()
    if (result.status !== 'ok') reply.status(503)
    return result
  }
}

@Module({})
export class AppModule {
  static register(
    health: HealthService,
    auth: AuthService,
    memories: MemoriesService,
    account: AccountService,
  ): DynamicModule {
    return {
      module: AppModule,
      controllers: [HealthController, AuthController, MemoriesController, AccountController],
      providers: [
        { provide: HEALTH_SERVICE, useValue: health },
        { provide: AUTH_SERVICE, useValue: auth },
        { provide: MEMORIES_SERVICE, useValue: memories },
        { provide: ACCOUNT_SERVICE, useValue: account },
      ],
    }
  }
}
