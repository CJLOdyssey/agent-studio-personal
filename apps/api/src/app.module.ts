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
import { AUDIT_QUERY_SERVICE, AuditController } from './audit/audit.controller.js'
import type { AuditQueryService } from './audit/audit_query.service.js'
import { DATA_RIGHTS_SERVICE, DataRightsController } from './data_rights/data_rights.controller.js'
import type { DataRightsService } from './data_rights/data_rights.service.js'
import {
  ModelsController,
  PROVIDER_MODELS_SERVICE,
  ProvidersController,
} from './models/provider_models.controller.js'
import type { ProviderModelsService } from './models/provider_models.service.js'
import { CHAT_SERVICE, ChatController } from './chat/chat.controller.js'
import type { ChatService } from './chat/chat.service.js'
import { FILES_SERVICE, FilesController } from './files/files_controller.js'
import type { FilesService } from './files/files_service.js'
import {
  KNOWLEDGE_BASES_SERVICE,
  KnowledgeBasesController,
} from './kb/knowledge_bases_controller.js'
import type { KnowledgeBasesService } from './kb/knowledge_bases_service.js'
import { SETTINGS_SERVICE, SettingsController } from './settings/settings.controller.js'
import type { SettingsService } from './settings/settings.service.js'
import {
  NOTIFICATIONS_SERVICE,
  NotificationsController,
} from './notifications/notifications.controller.js'
import type { NotificationsService } from './notifications/notifications.service.js'
import { AGENTS_SERVICE, AgentsController } from './agents/agents_controller.js'
import type { AgentsService } from './agents/agents_service.js'
import { RESOURCES_SERVICE, ResourcesController } from './resources/resources_controller.js'
import type { ResourcesService } from './resources/resources_service.js'
import { PROJECTS_SERVICE, ProjectsController } from './projects/projects_controller.js'
import type { ProjectsService } from './projects/projects_service.js'
import { TODOS_SERVICE, TodosController } from './todos/todos_controller.js'
import type { TodosService } from './todos/todos_service.js'
import {
  SCHEDULED_TASKS_SERVICE,
  ScheduledTasksController,
} from './scheduled/scheduled_controller.js'
import type { ScheduledTasksService } from './scheduled/scheduled_service.js'
import { ARTIFACTS_SERVICE, ArtifactsController } from './artifacts/artifacts_controller.js'
import type { ArtifactsService } from './artifacts/artifacts_service.js'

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
    auditQuery: AuditQueryService,
    dataRights: DataRightsService,
    providerModels: ProviderModelsService,
    chat: ChatService,
    settings: SettingsService,
    notifications: NotificationsService,
    files: FilesService,
    knowledgeBases: KnowledgeBasesService,
    agents: AgentsService,
    resources: ResourcesService,
    projects: ProjectsService,
    todos: TodosService,
    scheduledTasks: ScheduledTasksService,
    artifacts: ArtifactsService,
  ): DynamicModule {
    return {
      module: AppModule,
      controllers: [
        HealthController,
        AuthController,
        MemoriesController,
        AccountController,
        AuditController,
        DataRightsController,
        ProvidersController,
        ModelsController,
        ChatController,
        FilesController,
        KnowledgeBasesController,
        SettingsController,
        NotificationsController,
        AgentsController,
        ResourcesController,
        ProjectsController,
        TodosController,
        ScheduledTasksController,
        ArtifactsController,
      ],
      providers: [
        { provide: HEALTH_SERVICE, useValue: health },
        { provide: AUTH_SERVICE, useValue: auth },
        { provide: MEMORIES_SERVICE, useValue: memories },
        { provide: ACCOUNT_SERVICE, useValue: account },
        { provide: AUDIT_QUERY_SERVICE, useValue: auditQuery },
        { provide: DATA_RIGHTS_SERVICE, useValue: dataRights },
        { provide: PROVIDER_MODELS_SERVICE, useValue: providerModels },
        { provide: CHAT_SERVICE, useValue: chat },
        { provide: SETTINGS_SERVICE, useValue: settings },
        { provide: NOTIFICATIONS_SERVICE, useValue: notifications },
        { provide: FILES_SERVICE, useValue: files },
        { provide: KNOWLEDGE_BASES_SERVICE, useValue: knowledgeBases },
        { provide: AGENTS_SERVICE, useValue: agents },
        { provide: RESOURCES_SERVICE, useValue: resources },
        { provide: PROJECTS_SERVICE, useValue: projects },
        { provide: TODOS_SERVICE, useValue: todos },
        { provide: SCHEDULED_TASKS_SERVICE, useValue: scheduledTasks },
        { provide: ARTIFACTS_SERVICE, useValue: artifacts },
      ],
    }
  }
}
