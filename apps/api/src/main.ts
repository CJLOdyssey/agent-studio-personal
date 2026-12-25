import 'reflect-metadata'
import { randomUUID } from 'node:crypto'
import pg from 'pg'
import { Redis } from 'ioredis'
import { NestFactory } from '@nestjs/core'
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify'
import multipart from '@fastify/multipart'
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import type { Logger } from 'pino'
import {
  createLogger,
  loadConfig,
  type AppConfig,
  type EmbeddingTransport,
  type RerankTransport,
} from '@agentstudio/platform'
import { AppModule } from './app.module.js'
import { HealthService } from './infra/health.service.js'
import { applySecurityHeaders } from './infra/security_headers.js'
import { ObjectStorage } from './infra/object-storage.js'
import { AllExceptionsFilter } from './errors.js'
import { AuthService } from './auth/auth.service.js'
import { createMailProvider, type MailProvider } from './auth/mail-provider.js'
import { VaultEmailCipher } from './auth/email.js'
import { AuditService } from './audit/audit.service.js'
import { MemoriesService } from './memories/memories.service.js'
import { AccountService } from './account/account_service.js'
import { AuditQueryService } from './audit/audit_query.service.js'
import { DataRightsService } from './data_rights/data_rights.service.js'
import { DataJobQueue } from './infra/data_job_queue.js'
import { ProviderModelsService } from './models/provider_models.service.js'
import { ChatService } from './chat/chat.service.js'
import { ChatStreamRegistry } from './chat/chat_stream_registry.js'
import { SensitiveContentFilter } from './chat/sensitive_filter.js'
import { FilesService } from './files/files_service.js'
import { KnowledgeBasesService } from './kb/knowledge_bases_service.js'
import { SettingsService } from './settings/settings.service.js'
import { NotificationsService } from './notifications/notifications.service.js'
import { AgentsService } from './agents/agents_service.js'
import { ResourcesService } from './resources/resources_service.js'
import { ProjectsService } from './projects/projects_service.js'
import { TodosService } from './todos/todos_service.js'
import { ScheduledTasksService } from './scheduled/scheduled_service.js'
import { ArtifactsService } from './artifacts/artifacts_service.js'
import { OpenAICompatibleAdapter, type ChatStreamTimeouts } from './models/provider_adapter.js'
import { ToolLoopRuntime } from './tools/tool_loop_runtime.js'
import { createToolRunnerClient } from './tools/tool_runner_client.js'

const { Pool } = pg

export interface ApiRuntime {
  app: NestFastifyApplication
  config: AppConfig
  close: () => Promise<void>
}

export interface ChatRuntimeOptions {
  /** Test-only adapter override (e.g. deterministic SSE contract upstream). */
  adapter?: OpenAICompatibleAdapter
  streamTimeouts?: Partial<ChatStreamTimeouts>
  retryDelayMs?: number
  heartbeatMs?: number
  /** Optional hot-reloaded JSON custom-term rules file for privacy filtering tests. */
  sensitiveRulesPath?: string
}

export interface KbRuntimeOptions {
  /** Test-only override for OpenAI-compatible /embeddings HTTP transport. */
  embeddingTransport?: EmbeddingTransport
  /** Test-only override for embedding retry backoff. */
  embeddingRetryDelaysMs?: readonly number[]
  /** Test-only override for OpenAI-compatible /rerank HTTP transport. */
  rerankTransport?: RerankTransport
}

export interface CreateAppOptions {
  /** Test-only override; production uses createMailProvider(config). */
  mailProvider?: MailProvider
  /** Test-only override for capturing structured logs during integration checks. */
  logger?: Logger
  chat?: ChatRuntimeOptions
  kb?: KbRuntimeOptions
  tools?: import('./tools/tool_executor.js').ToolRuntimeOptions
  mcp?: import('./mcp/mcp_client.js').McpRuntimeOptions
}

export async function createApp(options: CreateAppOptions = {}): Promise<ApiRuntime> {
  const config = loadConfig()
  const logger =
    options.logger ??
    createLogger({
      service: 'agentstudio-api',
      env: config.NODE_ENV,
      level: config.LOG_LEVEL,
    })
  const pool = new Pool({ connectionString: config.DATABASE_URL, max: 10 })
  const redis = new Redis(config.REDIS_URL, {
    maxRetriesPerRequest: 1,
    enableOfflineQueue: false,
    retryStrategy: (times: number) => Math.min(times * 200, 2000),
  })
  redis.on('error', (err: Error) => {
    logger.warn({ error: err.name }, 'redis client error')
  })
  const storage = new ObjectStorage({
    endpoint: config.S3_ENDPOINT,
    bucket: config.S3_BUCKET,
    region: config.S3_REGION,
    forcePathStyle: config.S3_FORCE_PATH_STYLE,
    accessKeyId: config.S3_ACCESS_KEY_ID,
    secretAccessKey: config.S3_SECRET_ACCESS_KEY,
  })
  void storage.ensureBucket().catch((err: unknown) => {
    logger.warn(
      { error: err instanceof Error ? err.name : 'unknown' },
      'object storage bucket check failed at startup',
    )
  })
  if (redis.status !== 'ready') {
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, 3000)
      redis.once('ready', () => {
        clearTimeout(timer)
        resolve()
      })
    })
  }
  const health = new HealthService({ config, pool, redis, storage, logger })
  const mailProvider = options.mailProvider ?? createMailProvider(config)
  const audit = new AuditService({ config, pool, logger })
  const emailCipher = new VaultEmailCipher(config)
  const auth = new AuthService({
    config,
    pool,
    redis,
    logger,
    mailProvider,
    emailCipher,
    audit,
  })
  const memories = new MemoriesService({ pool, audit })
  const account = new AccountService({ pool, audit, auth, emailCipher })
  const auditQuery = new AuditQueryService(pool)
  const dataJobQueue = new DataJobQueue(config.REDIS_URL, logger)
  const dataRights = new DataRightsService({ pool, audit, storage, queue: dataJobQueue, auth })
  const providerModels = new ProviderModelsService({ pool, audit, config })
  const chatRegistry = new ChatStreamRegistry()
  const sensitiveFilter = new SensitiveContentFilter({
    ...(options.chat?.sensitiveRulesPath
      ? { rulesPath: options.chat.sensitiveRulesPath }
      : process.env.SENSITIVE_FILTER_RULES_PATH
        ? { rulesPath: process.env.SENSITIVE_FILTER_RULES_PATH }
        : {}),
    logger,
  })
  const files = new FilesService({
    pool,
    storage,
    kbDocumentMaxBytes: config.KB_DOCUMENT_MAX_BYTES,
    uploadQuotaBytes: config.UPLOAD_QUOTA_BYTES,
  })
  const knowledgeBases = new KnowledgeBasesService({
    pool,
    storage,
    audit,
    config,
    ...(options.kb?.embeddingTransport
      ? { embeddingTransport: options.kb.embeddingTransport }
      : {}),
    ...(options.kb?.embeddingRetryDelaysMs
      ? { embeddingRetryDelaysMs: options.kb.embeddingRetryDelaysMs }
      : {}),
    ...(options.kb?.rerankTransport ? { rerankTransport: options.kb.rerankTransport } : {}),
    logger,
  })
  const projects = new ProjectsService(pool, storage, audit)
  const todos = new TodosService(pool, audit)
  const scheduledTasks = new ScheduledTasksService(pool, audit)
  const artifacts = new ArtifactsService(pool, audit)
  const sharedMcpRuntime = {
    redis,
    ...(config.APP_ORIGIN ? { publicOrigin: config.APP_ORIGIN } : {}),
    ...(config.MCP_OAUTH_AUTHORIZE_URL && config.MCP_OAUTH_TOKEN_URL
      ? {
          oauthFallbackEndpoints: {
            authorizeUrl: config.MCP_OAUTH_AUTHORIZE_URL,
            tokenUrl: config.MCP_OAUTH_TOKEN_URL,
          },
        }
      : {}),
    ...options.mcp,
  }
  const sandboxRunner = options.tools?.sandboxRunner ?? createToolRunnerClient(config)
  const toolRuntime = {
    ...options.tools,
    ...(sandboxRunner ? { sandboxRunner } : {}),
  }
  const toolLoop = new ToolLoopRuntime({
    pool,
    audit,
    config,
    mcpRuntime: sharedMcpRuntime,
    toolRuntime,
  })
  const chat = new ChatService({
    pool,
    redis,
    audit,
    providerModels,
    logger,
    adapter: options.chat?.adapter ?? new OpenAICompatibleAdapter(),
    registry: chatRegistry,
    streamTimeouts: options.chat?.streamTimeouts,
    retryDelayMs: options.chat?.retryDelayMs,
    heartbeatMs: options.chat?.heartbeatMs,
    sensitiveFilter,
    files,
    knowledgeRetrieval: knowledgeBases.getRetrievalService(),
    projects,
    config,
    toolLoop,
  })
  const settings = new SettingsService({ pool, audit, logger })
  const notifications = new NotificationsService(pool)
  const agents = new AgentsService(pool, audit)
  const resources = new ResourcesService(
    pool,
    audit,
    config,
    undefined,
    toolRuntime,
    sharedMcpRuntime,
  )
  const adapter = new FastifyAdapter({ genReqId: () => randomUUID() })
  const app = await NestFactory.create<NestFastifyApplication>(
    AppModule.register(
      health,
      auth,
      memories,
      account,
      auditQuery,
      dataRights,
      providerModels,
      chat,
      settings,
      notifications,
      files,
      knowledgeBases,
      agents,
      resources,
      projects,
      todos,
      scheduledTasks,
      artifacts,
    ),
    adapter,
  )
  await app.register(multipart, {
    limits: { fileSize: 512 * 1024, files: 1, fields: 5, parts: 10 },
    throwFileSizeLimit: true,
  })
  const instance = app.getHttpAdapter().getInstance() as FastifyInstance
  instance.addHook('onRequest', (req: FastifyRequest, reply: FastifyReply, done: () => void) => {
    reply.header('X-Request-Id', req.id)
    applySecurityHeaders(reply)
    done()
  })
  instance.addHook('onResponse', (req: FastifyRequest, reply: FastifyReply, done: () => void) => {
    logger.info(
      {
        request_id: req.id,
        method: req.method,
        path: req.url.split('?')[0],
        status_code: reply.statusCode,
        duration_ms: Math.round(reply.elapsedTime * 100) / 100,
      },
      'request completed',
    )
    done()
  })
  app.useGlobalFilters(new AllExceptionsFilter(logger))
  app.enableShutdownHooks()
  await app.init()
  return {
    app,
    config,
    close: async () => {
      await app.close()
      sandboxRunner?.close?.()
      await dataJobQueue.close()
      await redis.quit().catch(() => undefined)
      await pool.end().catch(() => undefined)
    },
  }
}

async function bootstrap(): Promise<void> {
  const runtime = await createApp()
  await runtime.app.listen(runtime.config.PORT, '0.0.0.0')
  // eslint-disable-next-line no-console
  console.log(JSON.stringify({ service: 'agentstudio-api', listening: runtime.config.PORT }))
  const shutdown = () => {
    runtime.close().finally(() => process.exit(0))
  }
  process.on('SIGINT', shutdown)
  process.on('SIGTERM', shutdown)
}

// Only run the HTTP server when this file is the entrypoint, not when imported by smoke tests.
const isDirectRun = process.argv[1]?.endsWith('/main.js') || process.argv[1]?.endsWith('/main.ts')
if (isDirectRun) {
  bootstrap().catch((err: unknown) => {
    // eslint-disable-next-line no-console
    console.error(err instanceof Error ? err.message : 'api bootstrap failed')
    process.exitCode = 1
  })
}
