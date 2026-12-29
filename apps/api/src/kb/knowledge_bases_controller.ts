import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Inject,
  Param,
  Patch,
  Post,
  Query,
  Req,
  Res,
} from '@nestjs/common'
import type { FastifyReply, FastifyRequest } from 'fastify'
import { AUTH_SERVICE } from '../auth/auth.controller.js'
import type { AuthService } from '../auth/auth.service.js'
import { getHeader } from '../auth/csrf.js'
import { KB_QA_TEMPLATE_FILENAME, KB_QA_TEMPLATE_MIME } from '@agentstudio/contracts'
import { buildKbQaTemplateXlsx } from './kb_qa_template.js'
import type { KnowledgeBasesService, RequestContext } from './knowledge_bases_service.js'

export const KNOWLEDGE_BASES_SERVICE = 'KNOWLEDGE_BASES_SERVICE'

function extractBearer(req: FastifyRequest): string | undefined {
  const auth = getHeader(req, 'authorization')
  if (!auth?.startsWith('Bearer ')) return undefined
  return auth.slice(7).trim() || undefined
}

function requestContext(req: FastifyRequest): RequestContext {
  return {
    requestId: req.id,
    ip: req.ip,
    userAgent: getHeader(req, 'user-agent'),
  }
}

function encodeRfc5987(value: string): string {
  return encodeURIComponent(value).replace(/['()*]/g, (char) => {
    return `%${char.charCodeAt(0).toString(16).toUpperCase()}`
  })
}

@Controller('v1')
export class KnowledgeBasesController {
  constructor(
    @Inject(AUTH_SERVICE) private readonly auth: AuthService,
    @Inject(KNOWLEDGE_BASES_SERVICE) private readonly kbs: KnowledgeBasesService,
  ) {}

  @Get('kb-folders')
  async listFolders(@Req() req: FastifyRequest) {
    const { userId } = await this.auth.authenticate(extractBearer(req))
    return this.kbs.listFolders(userId)
  }

  @Post('kb-folders')
  async createFolder(@Body() body: unknown, @Req() req: FastifyRequest) {
    const { userId } = await this.auth.authenticate(extractBearer(req))
    return this.kbs.createFolder(userId, body, requestContext(req))
  }

  @Patch('kb-folders/:id')
  async updateFolder(@Param('id') id: string, @Body() body: unknown, @Req() req: FastifyRequest) {
    const { userId } = await this.auth.authenticate(extractBearer(req))
    return this.kbs.updateFolder(userId, id, body, requestContext(req))
  }

  @Delete('kb-folders/:id')
  @HttpCode(204)
  async deleteFolder(@Param('id') id: string, @Req() req: FastifyRequest): Promise<void> {
    const { userId } = await this.auth.authenticate(extractBearer(req))
    await this.kbs.deleteFolder(userId, id, requestContext(req))
  }

  @Post('knowledge-bases')
  async createKnowledgeBase(@Body() body: unknown, @Req() req: FastifyRequest) {
    const { userId } = await this.auth.authenticate(extractBearer(req))
    return this.kbs.createKnowledgeBase(userId, body, requestContext(req))
  }

  @Get('knowledge-bases')
  async listKnowledgeBases(@Query() query: unknown, @Req() req: FastifyRequest) {
    const { userId } = await this.auth.authenticate(extractBearer(req))
    return this.kbs.listKnowledgeBases(
      userId,
      typeof query === 'object' && query !== null ? (query as Record<string, unknown>) : {},
    )
  }

  @Get('knowledge-bases/qa-template')
  async downloadQaTemplate(
    @Req() req: FastifyRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    await this.auth.authenticate(extractBearer(req))
    const template = buildKbQaTemplateXlsx()
    reply.header('Content-Type', KB_QA_TEMPLATE_MIME)
    reply.header(
      'Content-Disposition',
      `attachment; filename="qa-template.xlsx"; filename*=UTF-8''${encodeRfc5987(KB_QA_TEMPLATE_FILENAME)}`,
    )
    reply.header('X-Content-Type-Options', 'nosniff')
    reply.header('Cache-Control', 'no-store')
    return template
  }

  @Get('knowledge-bases/:id')
  async getKnowledgeBase(@Param('id') id: string, @Req() req: FastifyRequest) {
    const { userId } = await this.auth.authenticate(extractBearer(req))
    return this.kbs.getKnowledgeBase(userId, id)
  }

  @Patch('knowledge-bases/:id')
  async updateKnowledgeBase(
    @Param('id') id: string,
    @Body() body: unknown,
    @Req() req: FastifyRequest,
  ) {
    const { userId } = await this.auth.authenticate(extractBearer(req))
    return this.kbs.updateKnowledgeBase(userId, id, body, requestContext(req))
  }

  @Get('knowledge-bases/:id/test-history')
  async listKnowledgeBaseTestHistory(
    @Param('id') id: string,
    @Query() query: unknown,
    @Req() req: FastifyRequest,
  ) {
    const { userId } = await this.auth.authenticate(extractBearer(req))
    const limit =
      typeof query === 'object' &&
      query !== null &&
      typeof (query as Record<string, unknown>).limit === 'string'
        ? ((query as Record<string, string>).limit as string)
        : undefined
    return this.kbs.listSearchHistory(userId, id, limit)
  }

  @Post('knowledge-bases/:id/documents')
  @HttpCode(202)
  async createDocument(@Param('id') id: string, @Body() body: unknown, @Req() req: FastifyRequest) {
    const { userId } = await this.auth.authenticate(extractBearer(req))
    return this.kbs.createDocument(
      userId,
      id,
      body,
      getHeader(req, 'idempotency-key'),
      requestContext(req),
    )
  }

  @Post('knowledge-bases/:id/documents/import-csv')
  @HttpCode(202)
  async importCsvDocument(
    @Param('id') id: string,
    @Body() body: unknown,
    @Req() req: FastifyRequest,
  ) {
    const { userId } = await this.auth.authenticate(extractBearer(req))
    return this.kbs.importCsvDocument(
      userId,
      id,
      body,
      getHeader(req, 'idempotency-key'),
      requestContext(req),
    )
  }

  @Post('knowledge-bases/:id/documents/bulk-import')
  @HttpCode(202)
  async importBulkDocuments(
    @Param('id') id: string,
    @Body() body: unknown,
    @Req() req: FastifyRequest,
  ) {
    const { userId } = await this.auth.authenticate(extractBearer(req))
    return this.kbs.importBulkDocuments(
      userId,
      id,
      body,
      getHeader(req, 'idempotency-key'),
      requestContext(req),
    )
  }

  @Post('knowledge-bases/:id/documents/blank')
  @HttpCode(202)
  async createBlankDocument(
    @Param('id') id: string,
    @Body() body: unknown,
    @Req() req: FastifyRequest,
  ) {
    const { userId } = await this.auth.authenticate(extractBearer(req))
    return this.kbs.createBlankDocument(userId, id, body, requestContext(req))
  }

  @Post('knowledge-bases/:id/image-datasets')
  @HttpCode(202)
  async createImageDataset(
    @Param('id') id: string,
    @Body() body: unknown,
    @Req() req: FastifyRequest,
  ) {
    const { userId } = await this.auth.authenticate(extractBearer(req))
    return this.kbs.createImageDataset(
      userId,
      id,
      body,
      getHeader(req, 'idempotency-key'),
      requestContext(req),
    )
  }

  @Post('knowledge-bases/:id/export')
  @HttpCode(202)
  async exportKnowledgeBase(
    @Param('id') id: string,
    @Body() body: unknown,
    @Req() req: FastifyRequest,
  ) {
    const { userId } = await this.auth.authenticate(extractBearer(req))
    return this.kbs.exportKnowledgeBase(
      userId,
      id,
      body,
      getHeader(req, 'idempotency-key'),
      requestContext(req),
    )
  }

  @Get('knowledge-bases/:id/doc-folders')
  async listDocumentFolders(@Param('id') id: string, @Req() req: FastifyRequest) {
    const { userId } = await this.auth.authenticate(extractBearer(req))
    return this.kbs.listDocumentFolders(userId, id)
  }

  @Get('knowledge-bases/:id/websites')
  async listWebsites(@Param('id') id: string, @Req() req: FastifyRequest) {
    const { userId } = await this.auth.authenticate(extractBearer(req))
    return this.kbs.listWebsites(userId, id)
  }

  @Post('knowledge-bases/:id/websites/sync')
  async syncWebsites(
    @Param('id') id: string,
    @Body() body: unknown,
    @Req() req: FastifyRequest,
  ) {
    const { userId } = await this.auth.authenticate(extractBearer(req))
    return this.kbs.syncWebsites(userId, id, body, requestContext(req))
  }

  @Post('knowledge-bases/:id/doc-folders')
  async createDocumentFolder(
    @Param('id') id: string,
    @Body() body: unknown,
    @Req() req: FastifyRequest,
  ) {
    const { userId } = await this.auth.authenticate(extractBearer(req))
    return this.kbs.createDocumentFolder(userId, id, body, requestContext(req))
  }

  @Patch('doc-folders/:id')
  async updateDocumentFolder(
    @Param('id') id: string,
    @Body() body: unknown,
    @Req() req: FastifyRequest,
  ) {
    const { userId } = await this.auth.authenticate(extractBearer(req))
    return this.kbs.updateDocumentFolder(userId, id, body, requestContext(req))
  }

  @Delete('doc-folders/:id')
  @HttpCode(204)
  async deleteDocumentFolder(@Param('id') id: string, @Req() req: FastifyRequest): Promise<void> {
    const { userId } = await this.auth.authenticate(extractBearer(req))
    await this.kbs.deleteDocumentFolder(userId, id, requestContext(req))
  }

  @Get('knowledge-bases/:id/agents')
  async listKnowledgeBaseAgents(@Param('id') id: string, @Req() req: FastifyRequest) {
    const { userId } = await this.auth.authenticate(extractBearer(req))
    return this.kbs.listKnowledgeBaseAgents(userId, id)
  }

  @Delete('knowledge-bases/:id')
  @HttpCode(204)
  async deleteKnowledgeBase(@Param('id') id: string, @Req() req: FastifyRequest): Promise<void> {
    const { userId } = await this.auth.authenticate(extractBearer(req))
    await this.kbs.deleteKnowledgeBase(userId, id, requestContext(req))
  }

  @Post('knowledge-bases/:id/reindex')
  async reindexKnowledgeBase(
    @Param('id') id: string,
    @Body() body: unknown,
    @Req() req: FastifyRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    const { userId } = await this.auth.authenticate(extractBearer(req))
    const result = await this.kbs.reindexKnowledgeBase(userId, id, body, requestContext(req))
    if (result.kind === 'job') {
      reply.status(202)
      return result.job
    }
    reply.status(200)
    return result.kb
  }

  @Get('knowledge-bases/:id/search-config')
  async getSearchConfig(@Param('id') id: string, @Req() req: FastifyRequest) {
    const { userId } = await this.auth.authenticate(extractBearer(req))
    return this.kbs.getSearchConfig(userId, id)
  }

  @Patch('knowledge-bases/:id/search-config')
  async updateSearchConfig(
    @Param('id') id: string,
    @Body() body: unknown,
    @Req() req: FastifyRequest,
  ) {
    const { userId } = await this.auth.authenticate(extractBearer(req))
    return this.kbs.updateSearchConfig(userId, id, body, requestContext(req))
  }

  @Post('knowledge-bases/:id/search-test')
  @HttpCode(200)
  async searchTest(@Param('id') id: string, @Body() body: unknown, @Req() req: FastifyRequest) {
    const { userId } = await this.auth.authenticate(extractBearer(req))
    return this.kbs.searchTest(userId, id, body, requestContext(req))
  }

  @Get('knowledge-bases/:id/documents')
  async listDocuments(
    @Param('id') id: string,
    @Query() query: unknown,
    @Req() req: FastifyRequest,
  ) {
    const { userId } = await this.auth.authenticate(extractBearer(req))
    return this.kbs.listDocuments(
      userId,
      id,
      typeof query === 'object' && query !== null ? (query as Record<string, unknown>) : {},
    )
  }

  @Get('documents/:id')
  async getDocument(@Param('id') id: string, @Req() req: FastifyRequest) {
    const { userId } = await this.auth.authenticate(extractBearer(req))
    return this.kbs.getDocument(userId, id)
  }

  @Post('documents/:id/retry')
  @HttpCode(202)
  async retryDocument(@Param('id') id: string, @Req() req: FastifyRequest) {
    const { userId } = await this.auth.authenticate(extractBearer(req))
    return this.kbs.retryDocument(userId, id, requestContext(req))
  }

  @Post('documents/:id/move')
  @HttpCode(200)
  async moveDocument(@Param('id') id: string, @Body() body: unknown, @Req() req: FastifyRequest) {
    const { userId } = await this.auth.authenticate(extractBearer(req))
    return this.kbs.moveDocument(userId, id, body, requestContext(req))
  }

  @Get('documents/:id/error-report')
  async downloadErrorReport(
    @Param('id') id: string,
    @Req() req: FastifyRequest,
    @Res() reply: FastifyReply,
  ) {
    const { userId } = await this.auth.authenticate(extractBearer(req))
    const report = await this.kbs.getDocumentErrorReport(userId, id)
    return reply
      .status(200)
      .header('Content-Type', 'text/markdown; charset=utf-8')
      .header('Content-Disposition', `attachment; filename="${report.filename}"`)
      .header('Cache-Control', 'no-store')
      .send(report.content)
  }

  @Patch('documents/:id')
  async updateDocument(@Param('id') id: string, @Body() body: unknown, @Req() req: FastifyRequest) {
    const { userId } = await this.auth.authenticate(extractBearer(req))
    return this.kbs.updateDocument(userId, id, body, requestContext(req))
  }

  @Delete('documents/:id')
  @HttpCode(204)
  async deleteDocument(@Param('id') id: string, @Req() req: FastifyRequest): Promise<void> {
    const { userId } = await this.auth.authenticate(extractBearer(req))
    await this.kbs.deleteDocument(userId, id, requestContext(req))
  }

  @Get('documents/:id/chunks')
  async listDocumentChunks(
    @Param('id') id: string,
    @Query() query: unknown,
    @Req() req: FastifyRequest,
  ) {
    const { userId } = await this.auth.authenticate(extractBearer(req))
    return this.kbs.listDocumentChunks(
      userId,
      id,
      typeof query === 'object' && query !== null ? (query as Record<string, unknown>) : {},
    )
  }

  @Post('documents/:id/chunks')
  @HttpCode(200)
  async insertChunk(@Param('id') id: string, @Body() body: unknown, @Req() req: FastifyRequest) {
    const { userId } = await this.auth.authenticate(extractBearer(req))
    return this.kbs.insertChunk(userId, id, body, requestContext(req))
  }

  @Patch('chunks/:id')
  async updateChunk(@Param('id') id: string, @Body() body: unknown, @Req() req: FastifyRequest) {
    const { userId } = await this.auth.authenticate(extractBearer(req))
    return this.kbs.updateChunk(userId, id, body, requestContext(req))
  }

  @Delete('chunks/:id')
  @HttpCode(204)
  async deleteChunk(@Param('id') id: string, @Req() req: FastifyRequest): Promise<void> {
    const { userId } = await this.auth.authenticate(extractBearer(req))
    await this.kbs.deleteChunk(userId, id, requestContext(req))
  }
}
