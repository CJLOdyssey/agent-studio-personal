import { apiRequest, apiRequestBlob, apiRequestText, type AuthUser } from '../auth_store'
import type {
  components,
  McpOAuthStartResponse,
  OperationKey,
  operations,
  ResourceTestInput,
  ResourceTestResult,
} from './api_types'

export type Provider = components['schemas']['Provider']
export type ProviderList = operations['GET /providers']['response']
export type Model = components['schemas']['Model']
export type ModelList = operations['GET /models']['response']
export type Settings = components['schemas']['Settings']
export type UsageSummary = components['schemas']['UsageSummary']
export type ProviderCreateBody = operations['POST /providers']['body']
export type ModelCreateBody = operations['POST /models']['body']
export type RemoteModelsResponse = operations['GET /providers/{id}/remote-models']['response']
export type ProviderVerifyResponse = operations['POST /providers/{id}/verify']['response']
export type ModelTestResponse = operations['POST /models/{id}/test']['response']
export type ProviderDeleteResponse = operations['DELETE /providers/{id}']['response']
export type Conversation = components['schemas']['Conversation']
export type Message = components['schemas']['Message']
export type Citation = components['schemas']['Citation']
export type ToolCallSummary = components['schemas']['ToolCallSummary']
export type ToolCallConfirmResponse = components['schemas']['ToolCallConfirmResponse']
export type CitationDetail = components['schemas']['CitationDetail']
export type FileRecord = components['schemas']['File']
export type ConversationList = operations['GET /conversations']['response']
export type MessageList = operations['GET /conversations/{id}/messages']['response']
export type KnowledgeBase = components['schemas']['KnowledgeBase']
export type KnowledgeBaseList = operations['GET /knowledge-bases']['response']
export type KnowledgeBaseCreateBody = operations['POST /knowledge-bases']['body']
export type KBFolder = components['schemas']['KBFolder']
export type KbDocFolder = components['schemas']['KbDocFolder']
export type KbDocFolderCreateBody = operations['POST /knowledge-bases/{id}/doc-folders']['body']
export type KbFolderPatchBody = operations['PATCH /kb-folders/{id}']['body']
export type KbDocument = components['schemas']['Document']
export type KbDocumentList = operations['GET /knowledge-bases/{id}/documents']['response']
export type KbChunk = components['schemas']['Chunk']
export type KbChunkList = operations['GET /documents/{id}/chunks']['response']
export type KbSearchTestResult = operations['POST /knowledge-bases/{id}/search-test']['response']
export type KbJob = components['schemas']['Job']
export type KbReindexBody = operations['POST /knowledge-bases/{id}/reindex']['body']
export type KbReindexResponse = KnowledgeBase | KbJob
export type KbBlankDocumentBody = operations['POST /knowledge-bases/{id}/documents/blank']['body']
export type KbBulkImportBody =
  operations['POST /knowledge-bases/{id}/documents/bulk-import']['body']
export type KbImageDatasetBody = operations['POST /knowledge-bases/{id}/image-datasets']['body']
export type KbImageDatasetResponse =
  operations['POST /knowledge-bases/{id}/image-datasets']['response']
export type KbExportBody = operations['POST /knowledge-bases/{id}/export']['body']
export type KbCreateDocumentBody = operations['POST /knowledge-bases/{id}/documents']['body']
export type SearchConfig = components['schemas']['SearchConfig']
export type SearchConfigUpdate = components['schemas']['SearchConfigUpdate']
export type KbDocumentPatchBody = operations['PATCH /documents/{id}']['body']
export type Agent = components['schemas']['Agent']
export type AgentList = operations['GET /agents']['response']
export type AgentCreateBody = operations['POST /agents']['body']
export type AgentUpdateBody = operations['PATCH /agents/{id}']['body']
export type AgentWarning = NonNullable<Agent['warnings']>[number]
export type PromptUpgradeResult = components['schemas']['PromptUpgradeResult']
export type ResourceItem = components['schemas']['Resource']
export type ResourceList = operations['GET /resources']['response']
export type ResourceCreateBody = components['schemas']['ResourceCreate']
export type ResourceUpdateBody = operations['PATCH /resources/{id}']['body']
export type ResourceBulkBody = operations['POST /resources/bulk']['body']
export type ResourceReference = components['schemas']['AgentReference']
export type ResourceVersionSummary = components['schemas']['ResourceVersionSummary']
export type ResourceVersionDetail = components['schemas']['ResourceVersionDetail']
export type Project = components['schemas']['Project']
export type ProjectList = operations['GET /projects']['response']
export type ProjectFile = components['schemas']['ProjectFile']
export type ProjectMemory = components['schemas']['ProjectMemory']
export type ProjectFileList = operations['GET /projects/{id}/files']['response']
export type ProjectMemoryList = operations['GET /projects/{id}/memories']['response']
export type ProjectConversationList = operations['GET /projects/{id}/conversations']['response']
export type TodoItem = components['schemas']['Todo']
export type TodoList = operations['GET /todos']['response']
export type TodoCreateBody = operations['POST /todos']['body']
export type TodoUpdateBody = operations['PATCH /todos/{id}']['body']
export type TodoCompleteResult = operations['POST /todos/{id}/complete']['response']
export type TodoScope = NonNullable<operations['GET /todos']['query']['scope']>
export type TodoSort = NonNullable<operations['GET /todos']['query']['sort']>
export type ScheduledTaskItem = components['schemas']['ScheduledTask']
export type ScheduledTaskList = operations['GET /scheduled-tasks']['response']
export type ScheduledTaskRun = components['schemas']['TaskRun']
export type ScheduledTaskRunList = operations['GET /scheduled-tasks/{id}/runs']['response']
export type ScheduledTaskCreateBody = operations['POST /scheduled-tasks']['body']
export type ScheduledTaskUpdateBody = operations['PATCH /scheduled-tasks/{id}']['body']
export type NotificationItem = components['schemas']['Notification']
export type NotificationList = operations['GET /notifications']['response']
export type Artifact = components['schemas']['Artifact']
export type ArtifactList = operations['GET /artifacts']['response']
export type ArtifactVersion = components['schemas']['ArtifactVersion']
export type ArtifactCreateBody = operations['POST /artifacts']['body']
export type ArtifactUpdateBody = operations['PATCH /artifacts/{id}']['body']
export type MemoryItem = components['schemas']['Memory']
export type ExportCreateBody = operations['POST /exports']['body']
export type DataJob = components['schemas']['Job']
export type AuditLogItem = components['schemas']['AuditLog']
export type AuditListQuery = NonNullable<operations['GET /audit-logs']['query']>
export type AuditExportBody = operations['POST /audit-logs/export']['body']
export type UsageRange = 'month' | '7d' | '30d'
export type UsageSource =
  | 'chat'
  | 'agent_trial'
  | 'scheduled_task'
  | 'kb_ingest_embedding'
  | 'kb_ingest_llm'
  | 'kb_query_embedding'
  | 'kb_rerank'
  | 'kb_query_optimize'
export interface UsageEventsQuery {
  range?: UsageRange
  model?: string
  source?: UsageSource
  cursor?: string
  limit?: number
}
export interface UsageEventItem {
  id: string
  ts: string
  model_id: string | null
  model_name: string
  provider_name: string
  source: string
  agent_id: string | null
  task_id: string | null
  conversation_id: string | null
  input_tokens: number
  output_tokens: number
  calls: number
  usage_estimated: boolean
  cost_estimate: number
  status: string
}

export type ResourceQuery = NonNullable<operations['GET /resources']['query']>

function buildQuery(query: Record<string, string | undefined>): string {
  const params = new URLSearchParams()
  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined && value !== '') params.set(key, value)
  }
  const text = params.toString()
  return text ? `?${text}` : ''
}

async function call<K extends OperationKey>(
  key: K,
  path: string,
  options: {
    body?: operations[K]['body']
    headers?: Record<string, string | undefined>
    idempotencyKey?: string
  } = {},
): Promise<operations[K]['response']> {
  const method = key.split(' ')[0]
  const headers: Record<string, string> = {}
  for (const [name, value] of Object.entries(options.headers ?? {})) {
    if (value !== undefined) headers[name] = value
  }
  return apiRequest<operations[K]['response']>(
    path,
    {
      method,
      headers,
      ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
    },
    { idempotencyKey: options.idempotencyKey },
  )
}

export const modelsApi = {
  listProviders: () => call<'GET /providers'>('GET /providers', '/v1/providers'),
  createProvider: (body: ProviderCreateBody, idempotencyKey: string) =>
    call<'POST /providers'>('POST /providers', '/v1/providers', { body, idempotencyKey }),
  updateProvider: (id: string, body: operations['PATCH /providers/{id}']['body']) =>
    call<'PATCH /providers/{id}'>(
      'PATCH /providers/{id}',
      `/v1/providers/${encodeURIComponent(id)}`,
      {
        body,
      },
    ),
  deleteProvider: (id: string) =>
    call<'DELETE /providers/{id}'>(
      'DELETE /providers/{id}',
      `/v1/providers/${encodeURIComponent(id)}`,
    ),
  updateCredential: (id: string, body: operations['PATCH /providers/{id}/credential']['body']) =>
    call<'PATCH /providers/{id}/credential'>(
      'PATCH /providers/{id}/credential',
      `/v1/providers/${encodeURIComponent(id)}/credential`,
      { body },
    ),
  verifyProvider: (id: string, body: operations['POST /providers/{id}/verify']['body']) =>
    call<'POST /providers/{id}/verify'>(
      'POST /providers/{id}/verify',
      `/v1/providers/${encodeURIComponent(id)}/verify`,
      { body },
    ),
  remoteModels: (id: string) =>
    call<'GET /providers/{id}/remote-models'>(
      'GET /providers/{id}/remote-models',
      `/v1/providers/${encodeURIComponent(id)}/remote-models`,
    ),
  listModels: (query: operations['GET /models']['query'] = {}) =>
    call<'GET /models'>('GET /models', `/v1/models${buildQuery(query)}`),
  createModel: (body: ModelCreateBody, idempotencyKey: string) =>
    call<'POST /models'>('POST /models', '/v1/models', { body, idempotencyKey }),
  updateModel: (id: string, body: operations['PATCH /models/{id}']['body']) =>
    call<'PATCH /models/{id}'>('PATCH /models/{id}', `/v1/models/${encodeURIComponent(id)}`, {
      body,
    }),
  deleteModel: (id: string) =>
    call<'DELETE /models/{id}'>('DELETE /models/{id}', `/v1/models/${encodeURIComponent(id)}`),
  testModel: (id: string) =>
    call<'POST /models/{id}/test'>(
      'POST /models/{id}/test',
      `/v1/models/${encodeURIComponent(id)}/test`,
    ),
}

export const chatApi = {
  listConversations: (query: operations['GET /conversations']['query'] = {}) => {
    const params = new URLSearchParams()
    for (const [key, value] of Object.entries(query)) {
      if (value !== undefined && value !== '') params.set(key, String(value))
    }
    const text = params.toString()
    return apiRequest<ConversationList>(`/v1/conversations${text ? `?${text}` : ''}`)
  },
  getConversation: (id: string) =>
    apiRequest<Conversation>(`/v1/conversations/${encodeURIComponent(id)}`),
  renameConversation: (id: string, title: string) =>
    apiRequest<Conversation>(`/v1/conversations/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify({ title }),
    }),
  deleteConversation: (id: string) =>
    apiRequest<void>(`/v1/conversations/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  listMessages: (id: string, query: { cursor?: string; limit?: number } = {}) => {
    const params = new URLSearchParams()
    if (query.cursor) params.set('cursor', query.cursor)
    if (query.limit !== undefined) params.set('limit', String(query.limit))
    const text = params.toString()
    return apiRequest<MessageList>(
      `/v1/conversations/${encodeURIComponent(id)}/messages${text ? `?${text}` : ''}`,
    )
  },
  uploadAttachment: (file: File) => {
    const form = new FormData()
    form.append('purpose', 'chat_attachment')
    form.append('file', file, file.name)
    return apiRequest<FileRecord>('/v1/files', { method: 'POST', body: form })
  },
  getCitationDetail: (conversationId: string, messageId: string, index: number) =>
    apiRequest<CitationDetail>(
      `/v1/conversations/${encodeURIComponent(conversationId)}/messages/${encodeURIComponent(messageId)}/citations/${index}`,
    ),
  stopMessage: (conversationId: string, messageId: string) =>
    apiRequest<void>(`/v1/conversations/${encodeURIComponent(conversationId)}/stop`, {
      method: 'POST',
      body: JSON.stringify({ message_id: messageId }),
    }),
  confirmToolCall: (callId: string, decision: 'approve' | 'deny') =>
    apiRequest<ToolCallConfirmResponse>(`/v1/tool-calls/${encodeURIComponent(callId)}/confirm`, {
      method: 'POST',
      body: JSON.stringify({ decision }),
    }),
}

export const filesApi = {
  uploadKbDocument: (file: File) => {
    const form = new FormData()
    form.append('purpose', 'kb_document')
    form.append('file', file, file.name)
    return apiRequest<FileRecord>('/v1/files', { method: 'POST', body: form })
  },
  uploadProjectFile: (file: File) => {
    const form = new FormData()
    form.append('purpose', 'project_file')
    form.append('file', file, file.name)
    return apiRequest<FileRecord>('/v1/files', { method: 'POST', body: form })
  },
}

export const kbApi = {
  listFolders: () => call<'GET /kb-folders'>('GET /kb-folders', '/v1/kb-folders'),
  createFolder: (body: operations['POST /kb-folders']['body']) =>
    call<'POST /kb-folders'>('POST /kb-folders', '/v1/kb-folders', { body }),
  updateFolder: (id: string, body: KbFolderPatchBody) =>
    call<'PATCH /kb-folders/{id}'>(
      'PATCH /kb-folders/{id}',
      `/v1/kb-folders/${encodeURIComponent(id)}`,
      { body },
    ),
  deleteFolder: (id: string) =>
    call<'DELETE /kb-folders/{id}'>(
      'DELETE /kb-folders/{id}',
      `/v1/kb-folders/${encodeURIComponent(id)}`,
    ),
  list: (query: operations['GET /knowledge-bases']['query'] = {}) => {
    const params = new URLSearchParams()
    for (const [key, value] of Object.entries(query)) {
      if (value !== undefined && value !== '') params.set(key, String(value))
    }
    const text = params.toString()
    return call<'GET /knowledge-bases'>(
      'GET /knowledge-bases',
      `/v1/knowledge-bases${text ? `?${text}` : ''}`,
    )
  },
  create: (body: KnowledgeBaseCreateBody) =>
    call<'POST /knowledge-bases'>('POST /knowledge-bases', '/v1/knowledge-bases', { body }),
  get: (id: string) =>
    call<'GET /knowledge-bases/{id}'>(
      'GET /knowledge-bases/{id}',
      `/v1/knowledge-bases/${encodeURIComponent(id)}`,
    ),
  remove: (id: string) =>
    call<'DELETE /knowledge-bases/{id}'>(
      'DELETE /knowledge-bases/{id}',
      `/v1/knowledge-bases/${encodeURIComponent(id)}`,
    ),
  update: (id: string, body: operations['PATCH /knowledge-bases/{id}']['body']) =>
    call<'PATCH /knowledge-bases/{id}'>(
      'PATCH /knowledge-bases/{id}',
      `/v1/knowledge-bases/${encodeURIComponent(id)}`,
      { body },
    ),
  testHistory: (id: string) =>
    call<'GET /knowledge-bases/{id}/test-history'>(
      'GET /knowledge-bases/{id}/test-history',
      `/v1/knowledge-bases/${encodeURIComponent(id)}/test-history`,
    ),
  listAgents: (id: string) =>
    call<'GET /knowledge-bases/{id}/agents'>(
      'GET /knowledge-bases/{id}/agents',
      `/v1/knowledge-bases/${encodeURIComponent(id)}/agents`,
    ),
  reindex: async (id: string, body: KbReindexBody): Promise<KbReindexResponse> =>
    (await call<'POST /knowledge-bases/{id}/reindex'>(
      'POST /knowledge-bases/{id}/reindex',
      `/v1/knowledge-bases/${encodeURIComponent(id)}/reindex`,
      { body },
    )) as unknown as KbReindexResponse,
  getSearchConfig: (id: string) =>
    call<'GET /knowledge-bases/{id}/search-config'>(
      'GET /knowledge-bases/{id}/search-config',
      `/v1/knowledge-bases/${encodeURIComponent(id)}/search-config`,
    ),
  updateSearchConfig: (id: string, body: SearchConfigUpdate) =>
    call<'PATCH /knowledge-bases/{id}/search-config'>(
      'PATCH /knowledge-bases/{id}/search-config',
      `/v1/knowledge-bases/${encodeURIComponent(id)}/search-config`,
      { body },
    ),
  searchTest: (id: string, query: string) =>
    call<'POST /knowledge-bases/{id}/search-test'>(
      'POST /knowledge-bases/{id}/search-test',
      `/v1/knowledge-bases/${encodeURIComponent(id)}/search-test`,
      { body: { query } },
    ),
  downloadQaTemplate: () => apiRequestBlob('/v1/knowledge-bases/qa-template'),
  listWebsites: (id: string) =>
    call<'GET /knowledge-bases/{id}/websites'>(
      'GET /knowledge-bases/{id}/websites',
      `/v1/knowledge-bases/${encodeURIComponent(id)}/websites`,
    ),
  syncWebsites: (
    id: string,
    body: operations['POST /knowledge-bases/{id}/websites/sync']['body'],
  ) =>
    call<'POST /knowledge-bases/{id}/websites/sync'>(
      'POST /knowledge-bases/{id}/websites/sync',
      `/v1/knowledge-bases/${encodeURIComponent(id)}/websites/sync`,
      { body },
    ),
  listDocuments: (
    id: string,
    query: operations['GET /knowledge-bases/{id}/documents']['query'] = {},
  ) => {
    const params = new URLSearchParams()
    for (const [key, value] of Object.entries(query)) {
      if (value !== undefined && value !== '') params.set(key, String(value))
    }
    const text = params.toString()
    return call<'GET /knowledge-bases/{id}/documents'>(
      'GET /knowledge-bases/{id}/documents',
      `/v1/knowledge-bases/${encodeURIComponent(id)}/documents${text ? `?${text}` : ''}`,
    )
  },
  createDocument: (id: string, body: KbCreateDocumentBody, idempotencyKey: string) =>
    call<'POST /knowledge-bases/{id}/documents'>(
      'POST /knowledge-bases/{id}/documents',
      `/v1/knowledge-bases/${encodeURIComponent(id)}/documents`,
      { body, idempotencyKey },
    ),
  getDocument: (id: string) =>
    call<'GET /documents/{id}'>('GET /documents/{id}', `/v1/documents/${encodeURIComponent(id)}`),
  retryDocument: (id: string) =>
    call<'POST /documents/{id}/retry'>(
      'POST /documents/{id}/retry',
      `/v1/documents/${encodeURIComponent(id)}/retry`,
    ),
  documentErrorReport: (id: string) =>
    apiRequestText(`/v1/documents/${encodeURIComponent(id)}/error-report`),
  updateDocument: (id: string, body: KbDocumentPatchBody) =>
    call<'PATCH /documents/{id}'>(
      'PATCH /documents/{id}',
      `/v1/documents/${encodeURIComponent(id)}`,
      {
        body,
      },
    ),
  deleteDocument: (id: string) =>
    call<'DELETE /documents/{id}'>(
      'DELETE /documents/{id}',
      `/v1/documents/${encodeURIComponent(id)}`,
    ),
  listChunks: (docId: string, query: operations['GET /documents/{id}/chunks']['query'] = {}) => {
    const params = new URLSearchParams()
    for (const [key, value] of Object.entries(query)) {
      if (value !== undefined && value !== '') params.set(key, String(value))
    }
    const text = params.toString()
    return call<'GET /documents/{id}/chunks'>(
      'GET /documents/{id}/chunks',
      `/v1/documents/${encodeURIComponent(docId)}/chunks${text ? `?${text}` : ''}`,
    )
  },
  insertChunk: (docId: string, body: operations['POST /documents/{id}/chunks']['body']) =>
    call<'POST /documents/{id}/chunks'>(
      'POST /documents/{id}/chunks',
      `/v1/documents/${encodeURIComponent(docId)}/chunks`,
      { body },
    ),
  updateChunk: (chunkId: string, body: operations['PATCH /chunks/{id}']['body']) =>
    call<'PATCH /chunks/{id}'>('PATCH /chunks/{id}', `/v1/chunks/${encodeURIComponent(chunkId)}`, {
      body,
    }),
  deleteChunk: (chunkId: string) =>
    call<'DELETE /chunks/{id}'>('DELETE /chunks/{id}', `/v1/chunks/${encodeURIComponent(chunkId)}`),
  bulkImport: (id: string, body: KbBulkImportBody, idempotencyKey: string) =>
    call<'POST /knowledge-bases/{id}/documents/bulk-import'>(
      'POST /knowledge-bases/{id}/documents/bulk-import',
      `/v1/knowledge-bases/${encodeURIComponent(id)}/documents/bulk-import`,
      { body, idempotencyKey },
    ),
  createBlankDocument: (id: string, body: KbBlankDocumentBody) =>
    call<'POST /knowledge-bases/{id}/documents/blank'>(
      'POST /knowledge-bases/{id}/documents/blank',
      `/v1/knowledge-bases/${encodeURIComponent(id)}/documents/blank`,
      { body },
    ),
  createImageDataset: (id: string, body: KbImageDatasetBody, idempotencyKey: string) =>
    call<'POST /knowledge-bases/{id}/image-datasets'>(
      'POST /knowledge-bases/{id}/image-datasets',
      `/v1/knowledge-bases/${encodeURIComponent(id)}/image-datasets`,
      { body, idempotencyKey },
    ),
  exportKnowledgeBase: (id: string, body: KbExportBody, idempotencyKey: string) =>
    call<'POST /knowledge-bases/{id}/export'>(
      'POST /knowledge-bases/{id}/export',
      `/v1/knowledge-bases/${encodeURIComponent(id)}/export`,
      { body, idempotencyKey },
    ),
  listDocFolders: (id: string) =>
    call<'GET /knowledge-bases/{id}/doc-folders'>(
      'GET /knowledge-bases/{id}/doc-folders',
      `/v1/knowledge-bases/${encodeURIComponent(id)}/doc-folders`,
    ),
  createDocFolder: (id: string, body: KbDocFolderCreateBody) =>
    call<'POST /knowledge-bases/{id}/doc-folders'>(
      'POST /knowledge-bases/{id}/doc-folders',
      `/v1/knowledge-bases/${encodeURIComponent(id)}/doc-folders`,
      { body },
    ),
  updateDocFolder: (folderId: string, body: KbDocFolderCreateBody) =>
    call<'PATCH /doc-folders/{id}'>(
      'PATCH /doc-folders/{id}',
      `/v1/doc-folders/${encodeURIComponent(folderId)}`,
      { body },
    ),
  deleteDocFolder: (folderId: string) =>
    call<'DELETE /doc-folders/{id}'>(
      'DELETE /doc-folders/{id}',
      `/v1/doc-folders/${encodeURIComponent(folderId)}`,
    ),
}

export const jobsApi = {
  get: (id: string) =>
    call<'GET /jobs/{id}'>('GET /jobs/{id}', `/v1/jobs/${encodeURIComponent(id)}`),
}

export const agentsApi = {
  list: () => call<'GET /agents'>('GET /agents', '/v1/agents'),
  get: (id: string) =>
    call<'GET /agents/{id}'>('GET /agents/{id}', `/v1/agents/${encodeURIComponent(id)}`),
  create: (body: AgentCreateBody) => call<'POST /agents'>('POST /agents', '/v1/agents', { body }),
  update: (id: string, body: AgentUpdateBody, version?: number) =>
    call<'PATCH /agents/{id}'>('PATCH /agents/{id}', `/v1/agents/${encodeURIComponent(id)}`, {
      body,
      headers: version === undefined ? {} : { 'If-Match': String(version) },
    }),
  remove: (id: string) =>
    call<'DELETE /agents/{id}'>('DELETE /agents/{id}', `/v1/agents/${encodeURIComponent(id)}`),
  clearTrial: (id: string) =>
    call<'POST /agents/{id}/trial/clear'>(
      'POST /agents/{id}/trial/clear',
      `/v1/agents/${encodeURIComponent(id)}/trial/clear`,
    ),
  upgradePrompt: (id: string) =>
    call<'POST /agents/{id}/prompt-upgrade'>(
      'POST /agents/{id}/prompt-upgrade',
      `/v1/agents/${encodeURIComponent(id)}/prompt-upgrade`,
    ),
}

export const resourcesApi = {
  list: (query: ResourceQuery = {}) =>
    call<'GET /resources'>(
      'GET /resources',
      `/v1/resources${buildQuery({ type: query.type, q: query.q, status: query.status })}`,
    ),
  get: (id: string) =>
    call<'GET /resources/{id}'>('GET /resources/{id}', `/v1/resources/${encodeURIComponent(id)}`),
  create: (body: ResourceCreateBody) =>
    call<'POST /resources'>('POST /resources', '/v1/resources', { body }),
  update: (id: string, body: ResourceUpdateBody, version?: number) =>
    call<'PATCH /resources/{id}'>(
      'PATCH /resources/{id}',
      `/v1/resources/${encodeURIComponent(id)}`,
      {
        body,
        headers: version === undefined ? {} : { 'If-Match': String(version) },
      },
    ),
  remove: (id: string) =>
    call<'DELETE /resources/{id}'>(
      'DELETE /resources/{id}',
      `/v1/resources/${encodeURIComponent(id)}`,
    ),
  references: (id: string) =>
    call<'GET /resources/{id}/references'>(
      'GET /resources/{id}/references',
      `/v1/resources/${encodeURIComponent(id)}/references`,
    ),
  listVersions: (id: string) =>
    call<'GET /resources/{id}/versions'>(
      'GET /resources/{id}/versions',
      `/v1/resources/${encodeURIComponent(id)}/versions`,
    ),
  getVersion: (id: string, version: number) =>
    call<'GET /resources/{id}/versions/{version}'>(
      'GET /resources/{id}/versions/{version}',
      `/v1/resources/${encodeURIComponent(id)}/versions/${version}`,
    ),
  bulk: (body: ResourceBulkBody) =>
    call<'POST /resources/bulk'>('POST /resources/bulk', '/v1/resources/bulk', { body }),
  test: (id: string) =>
    apiRequest<ResourceTestResult>(`/v1/resources/${encodeURIComponent(id)}/test`, {
      method: 'POST',
    }),
  testTool: (id: string, body: ResourceTestInput) =>
    apiRequest<ResourceTestResult>(`/v1/resources/${encodeURIComponent(id)}/tools/test`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  refreshMcpTools: (id: string) =>
    apiRequest<ResourceItem>(`/v1/resources/${encodeURIComponent(id)}/mcp/refresh-tools`, {
      method: 'POST',
    }),
  startMcpOAuth: (id: string) =>
    apiRequest<McpOAuthStartResponse>(`/v1/resources/${encodeURIComponent(id)}/mcp/oauth/start`, {
      method: 'POST',
    }),
}

export const projectsApi = {
  list: (query: operations['GET /projects']['query'] = {}) =>
    call<'GET /projects'>(
      'GET /projects',
      `/v1/projects${buildQuery({
        status: query.status,
        q: query.q,
        sort: query.sort,
        cursor: query.cursor,
        limit: query.limit === undefined ? undefined : String(query.limit),
      })}`,
    ),
  get: (id: string) =>
    call<'GET /projects/{id}'>('GET /projects/{id}', `/v1/projects/${encodeURIComponent(id)}`),
  create: (body: operations['POST /projects']['body']) =>
    call<'POST /projects'>('POST /projects', '/v1/projects', { body }),
  update: (id: string, body: operations['PATCH /projects/{id}']['body']) =>
    call<'PATCH /projects/{id}'>('PATCH /projects/{id}', `/v1/projects/${encodeURIComponent(id)}`, {
      body,
    }),
  remove: (id: string) =>
    call<'DELETE /projects/{id}'>(
      'DELETE /projects/{id}',
      `/v1/projects/${encodeURIComponent(id)}`,
    ),
  archive: (id: string) =>
    call<'POST /projects/{id}/archive'>(
      'POST /projects/{id}/archive',
      `/v1/projects/${encodeURIComponent(id)}/archive`,
    ),
  restore: (id: string) =>
    call<'POST /projects/{id}/restore'>(
      'POST /projects/{id}/restore',
      `/v1/projects/${encodeURIComponent(id)}/restore`,
    ),
  conversations: (
    id: string,
    query: operations['GET /projects/{id}/conversations']['query'] = {},
  ) =>
    call<'GET /projects/{id}/conversations'>(
      'GET /projects/{id}/conversations',
      `/v1/projects/${encodeURIComponent(id)}/conversations${buildQuery({
        cursor: query.cursor,
        limit: query.limit === undefined ? undefined : String(query.limit),
      })}`,
    ),
  files: (id: string) =>
    call<'GET /projects/{id}/files'>(
      'GET /projects/{id}/files',
      `/v1/projects/${encodeURIComponent(id)}/files`,
    ),
  addFile: (id: string, body: operations['POST /projects/{id}/files']['body']) =>
    call<'POST /projects/{id}/files'>(
      'POST /projects/{id}/files',
      `/v1/projects/${encodeURIComponent(id)}/files`,
      { body },
    ),
  removeFile: (id: string, fileId: string) =>
    call<'DELETE /projects/{id}/files/{file_id}'>(
      'DELETE /projects/{id}/files/{file_id}',
      `/v1/projects/${encodeURIComponent(id)}/files/${encodeURIComponent(fileId)}`,
    ),
  memories: (id: string) =>
    call<'GET /projects/{id}/memories'>(
      'GET /projects/{id}/memories',
      `/v1/projects/${encodeURIComponent(id)}/memories`,
    ),
  addMemory: (id: string, content: string) =>
    call<'POST /projects/{id}/memories'>(
      'POST /projects/{id}/memories',
      `/v1/projects/${encodeURIComponent(id)}/memories`,
      { body: { content } },
    ),
  removeMemory: (id: string, memoryId: string) =>
    call<'DELETE /projects/{id}/memories/{memory_id}'>(
      'DELETE /projects/{id}/memories/{memory_id}',
      `/v1/projects/${encodeURIComponent(id)}/memories/${encodeURIComponent(memoryId)}`,
    ),
  setKbs: (id: string, kbIds: string[]) =>
    call<'PUT /projects/{id}/knowledge-bases'>(
      'PUT /projects/{id}/knowledge-bases',
      `/v1/projects/${encodeURIComponent(id)}/knowledge-bases`,
      { body: { kb_ids: kbIds } },
    ),
}

export const todosApi = {
  list: (query: operations['GET /todos']['query'] = {}) =>
    call<'GET /todos'>(
      'GET /todos',
      `/v1/todos${buildQuery({
        scope: query.scope,
        project_id: query.project_id,
        q: query.q,
        sort: query.sort,
        cursor: query.cursor,
        limit: query.limit === undefined ? undefined : String(query.limit),
      })}`,
    ),
  create: (body: TodoCreateBody, idempotencyKey: string) =>
    call<'POST /todos'>('POST /todos', '/v1/todos', { body, idempotencyKey }),
  get: (id: string) =>
    call<'GET /todos/{id}'>('GET /todos/{id}', `/v1/todos/${encodeURIComponent(id)}`),
  update: (id: string, body: TodoUpdateBody, version?: number) =>
    call<'PATCH /todos/{id}'>('PATCH /todos/{id}', `/v1/todos/${encodeURIComponent(id)}`, {
      body,
      headers: version === undefined ? {} : { 'If-Match': String(version) },
    }),
  remove: (id: string) =>
    call<'DELETE /todos/{id}'>('DELETE /todos/{id}', `/v1/todos/${encodeURIComponent(id)}`),
  complete: (id: string, idempotencyKey: string) =>
    call<'POST /todos/{id}/complete'>(
      'POST /todos/{id}/complete',
      `/v1/todos/${encodeURIComponent(id)}/complete`,
      { idempotencyKey },
    ),
  reopen: (id: string) =>
    call<'POST /todos/{id}/reopen'>(
      'POST /todos/{id}/reopen',
      `/v1/todos/${encodeURIComponent(id)}/reopen`,
    ),
}

export const scheduledTasksApi = {
  list: () => call<'GET /scheduled-tasks'>('GET /scheduled-tasks', '/v1/scheduled-tasks'),
  create: (body: ScheduledTaskCreateBody) =>
    call<'POST /scheduled-tasks'>('POST /scheduled-tasks', '/v1/scheduled-tasks', { body }),
  update: (id: string, body: ScheduledTaskUpdateBody) =>
    call<'PATCH /scheduled-tasks/{id}'>(
      'PATCH /scheduled-tasks/{id}',
      `/v1/scheduled-tasks/${encodeURIComponent(id)}`,
      { body },
    ),
  remove: (id: string) =>
    call<'DELETE /scheduled-tasks/{id}'>(
      'DELETE /scheduled-tasks/{id}',
      `/v1/scheduled-tasks/${encodeURIComponent(id)}`,
    ),
  pause: (id: string) =>
    call<'POST /scheduled-tasks/{id}/pause'>(
      'POST /scheduled-tasks/{id}/pause',
      `/v1/scheduled-tasks/${encodeURIComponent(id)}/pause`,
    ),
  resume: (id: string) =>
    call<'POST /scheduled-tasks/{id}/resume'>(
      'POST /scheduled-tasks/{id}/resume',
      `/v1/scheduled-tasks/${encodeURIComponent(id)}/resume`,
    ),
  runNow: (id: string, idempotencyKey: string) =>
    call<'POST /scheduled-tasks/{id}/run'>(
      'POST /scheduled-tasks/{id}/run',
      `/v1/scheduled-tasks/${encodeURIComponent(id)}/run`,
      { idempotencyKey },
    ),
  runs: (id: string, limit = 10) =>
    call<'GET /scheduled-tasks/{id}/runs'>(
      'GET /scheduled-tasks/{id}/runs',
      `/v1/scheduled-tasks/${encodeURIComponent(id)}/runs?limit=${limit}`,
    ),
  retryRun: (runId: string, idempotencyKey: string) =>
    call<'POST /task-runs/{id}/retry'>(
      'POST /task-runs/{id}/retry',
      `/v1/task-runs/${encodeURIComponent(runId)}/retry`,
      { idempotencyKey },
    ),
}

export type AuthCodePurpose = 'login' | 'register' | 'password_reset'
export type StepUpPurpose = 'account_delete' | 'clear_business'

export interface AuthSendCodeResponse {
  expires_in: number
  retry_after: number
}

export interface AuthLoginResponse {
  access_token: string
  token_type: 'bearer'
  expires_in: number
  user: AuthUser
}

export interface AuthAgreementFields {
  agree_terms: true
  terms_version: string
  privacy_version: string
  ai_notice_version: string
}

export interface AuthPasswordLoginBody extends AuthAgreementFields {
  email: string
  password: string
}

export interface AuthCodeLoginBody extends AuthAgreementFields {
  email: string
  code: string
}

export interface AuthRegisterBody extends AuthAgreementFields {
  email: string
  password: string
  code: string
}

export interface PasswordResetVerifyResponse {
  reset_token: string
  expires_in: number
}

const publicAuthOptions = { auth: false, retryOnUnauthorized: false } as const

export const authApi = {
  sendCode: (body: { email: string; purpose?: AuthCodePurpose }) =>
    apiRequest<AuthSendCodeResponse>(
      '/v1/auth/email/send',
      { method: 'POST', body: JSON.stringify(body) },
      publicAuthOptions,
    ),
  sendMeCode: (purpose: StepUpPurpose) =>
    apiRequest<AuthSendCodeResponse>('/v1/me/email-code', {
      method: 'POST',
      body: JSON.stringify({ purpose }),
    }),
  loginWithPassword: (body: AuthPasswordLoginBody) =>
    apiRequest<AuthLoginResponse>(
      '/v1/auth/login',
      { method: 'POST', body: JSON.stringify(body) },
      publicAuthOptions,
    ),
  codeLogin: (body: AuthCodeLoginBody) =>
    apiRequest<AuthLoginResponse>(
      '/v1/auth/email/code-login',
      { method: 'POST', body: JSON.stringify(body) },
      publicAuthOptions,
    ),
  register: (body: AuthRegisterBody) =>
    apiRequest<{ user: AuthUser }>(
      '/v1/auth/register',
      { method: 'POST', body: JSON.stringify(body) },
      publicAuthOptions,
    ),
  verifyPasswordResetCode: (body: { email: string; code: string }) =>
    apiRequest<PasswordResetVerifyResponse>(
      '/v1/auth/password/reset/verify',
      { method: 'POST', body: JSON.stringify(body) },
      publicAuthOptions,
    ),
  confirmPasswordReset: (body: { reset_token: string; new_password: string }) =>
    apiRequest<void>(
      '/v1/auth/password/reset/confirm',
      { method: 'POST', body: JSON.stringify(body) },
      publicAuthOptions,
    ),
  requestAccountDeletion: (code: string) =>
    apiRequest<{ deletion_due_at: string }>('/v1/me', {
      method: 'DELETE',
      body: JSON.stringify({ code }),
    }),
  cancelAccountDeletion: () =>
    apiRequest<AuthUser>('/v1/me/cancel-deletion', {
      method: 'POST',
      body: JSON.stringify({ confirm: true }),
    }),
}

export const dataRightsApi = {
  listMemories: () =>
    call<'GET /settings/memories'>('GET /settings/memories', '/v1/settings/memories'),
  createMemory: (content: string) =>
    call<'POST /settings/memories'>('POST /settings/memories', '/v1/settings/memories', {
      body: { content },
    }),
  deleteMemory: (id: string) =>
    call<'DELETE /settings/memories/{id}'>(
      'DELETE /settings/memories/{id}',
      `/v1/settings/memories/${encodeURIComponent(id)}`,
    ),
  createExport: (body: ExportCreateBody, idempotencyKey: string) =>
    call<'POST /exports'>('POST /exports', '/v1/exports', { body, idempotencyKey }),
  uploadBackup: async (file: File) => {
    const form = new FormData()
    form.append('file', file)
    form.append('purpose', 'backup')
    const uploaded = await apiRequest<components['schemas']['File']>('/v1/files', {
      method: 'POST',
      body: form,
    })
    return uploaded
  },
  createImport: (fileId: string, idempotencyKey: string) =>
    call<'POST /imports'>('POST /imports', '/v1/imports', {
      body: { file_id: fileId },
      idempotencyKey,
    }),
  clearBusiness: (code: string) =>
    call<'DELETE /data/business'>('DELETE /data/business', '/v1/data/business', {
      body: { confirmation: '清空' as const, code },
    }),
  getJob: (id: string) => jobsApi.get(id),
}

export const auditApi = {
  list: (query: AuditListQuery = {}) =>
    call<'GET /audit-logs'>(
      'GET /audit-logs',
      `/v1/audit-logs${buildQuery({
        range: query.range,
        category: query.category,
        q: query.q,
        cursor: query.cursor,
        limit: query.limit === undefined ? undefined : String(query.limit),
      })}`,
    ),
  exportCsv: (body: AuditExportBody, idempotencyKey: string) =>
    call<'POST /audit-logs/export'>('POST /audit-logs/export', '/v1/audit-logs/export', {
      body,
      idempotencyKey,
    }),
}

function newIdempotencyKey(prefix: string): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `${prefix}-${crypto.randomUUID()}`
  }
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
}

export { newIdempotencyKey }

export async function waitForDataJob(
  jobId: string,
  attempts = 80,
  intervalMs = 700,
): Promise<DataJob> {
  let latest: DataJob | null = null
  for (let index = 0; index < attempts; index += 1) {
    latest = await jobsApi.get(jobId)
    if (
      latest.status === 'succeeded' ||
      latest.status === 'failed' ||
      latest.status === 'canceled'
    ) {
      return latest
    }
    await new Promise((resolve) => window.setTimeout(resolve, intervalMs))
  }
  if (latest) return latest
  throw new Error('任务状态查询失败')
}

export const settingsApi = {
  get: () => call<'GET /settings'>('GET /settings', '/v1/settings'),
  patch: (body: operations['PATCH /settings']['body'], version?: number) =>
    call<'PATCH /settings'>('PATCH /settings', '/v1/settings', {
      body,
      headers: version === undefined ? {} : { 'If-Match': String(version) },
    }),
  reset: () => call<'POST /settings/reset'>('POST /settings/reset', '/v1/settings/reset'),
  usageSummary: (query: { range?: UsageRange; model?: string; source?: UsageSource } = {}) =>
    call<'GET /usage/summary'>(
      'GET /usage/summary',
      `/v1/usage/summary${buildQuery({
        range: query.range ?? 'month',
        model: query.model,
        source: query.source,
      })}`,
    ),
  cleanupPreview: () =>
    call<'GET /settings/cleanup-preview'>(
      'GET /settings/cleanup-preview',
      '/v1/settings/cleanup-preview',
    ),
  cleanupNow: () =>
    call<'POST /settings/cleanup'>('POST /settings/cleanup', '/v1/settings/cleanup'),
  unreadCount: () =>
    call<'GET /notifications/unread-count'>(
      'GET /notifications/unread-count',
      '/v1/notifications/unread-count',
    ),
}

export const usageApi = {
  events: (query: UsageEventsQuery = {}) =>
    call<'GET /usage/events'>(
      'GET /usage/events',
      `/v1/usage/events${buildQuery({
        range: query.range ?? 'month',
        model: query.model,
        source: query.source,
        cursor: query.cursor,
        limit: query.limit === undefined ? undefined : String(query.limit),
      })}`,
    ),
  exportCsv: (
    body: { range?: UsageRange; model?: string; source?: UsageSource },
    idempotencyKey: string,
  ) =>
    call<'POST /usage/export'>('POST /usage/export', '/v1/usage/export', {
      body,
      idempotencyKey,
    }),
}

export const notificationsApi = {
  list: (
    filter: 'all' | 'unread' | 'success' | 'info' | 'warning' | 'danger' = 'all',
    cursor?: string,
  ) =>
    call<'GET /notifications'>(
      'GET /notifications',
      `/v1/notifications${buildQuery({ filter: filter === 'all' ? undefined : filter, cursor, limit: '20' })}`,
    ),
  markRead: (id: string) =>
    call<'POST /notifications/{id}/read'>(
      'POST /notifications/{id}/read',
      `/v1/notifications/${encodeURIComponent(id)}/read`,
    ),
  markAllRead: () =>
    call<'POST /notifications/read-all'>(
      'POST /notifications/read-all',
      '/v1/notifications/read-all',
    ),
}

export const artifactsApi = {
  list: (query: { project_id?: string; q?: string; cursor?: string; limit?: number } = {}) =>
    call<'GET /artifacts'>(
      'GET /artifacts',
      `/v1/artifacts${buildQuery({
        project_id: query.project_id,
        q: query.q,
        cursor: query.cursor,
        limit: query.limit === undefined ? undefined : String(query.limit),
      })}`,
    ),
  create: (body: ArtifactCreateBody) =>
    call<'POST /artifacts'>('POST /artifacts', '/v1/artifacts', { body }),
  get: (id: string) =>
    call<'GET /artifacts/{id}'>('GET /artifacts/{id}', `/v1/artifacts/${encodeURIComponent(id)}`),
  update: (id: string, body: ArtifactUpdateBody, version?: number) =>
    call<'PATCH /artifacts/{id}'>(
      'PATCH /artifacts/{id}',
      `/v1/artifacts/${encodeURIComponent(id)}`,
      {
        body,
        headers: version === undefined ? {} : { 'If-Match': String(version) },
      },
    ),
  remove: (id: string) =>
    call<'DELETE /artifacts/{id}'>(
      'DELETE /artifacts/{id}',
      `/v1/artifacts/${encodeURIComponent(id)}`,
    ),
  download: (id: string) => apiRequestText(`/v1/artifacts/${encodeURIComponent(id)}/download`),
  versions: (id: string, includeContent = false) =>
    call<'GET /artifacts/{id}/versions'>(
      'GET /artifacts/{id}/versions',
      `/v1/artifacts/${encodeURIComponent(id)}/versions${includeContent ? '?include_content=true' : ''}`,
    ),
  restore: (id: string, revision: number) =>
    call<'POST /artifacts/{id}/versions/{revision}/restore'>(
      'POST /artifacts/{id}/versions/{revision}/restore',
      `/v1/artifacts/${encodeURIComponent(id)}/versions/${revision}/restore`,
    ),
}
