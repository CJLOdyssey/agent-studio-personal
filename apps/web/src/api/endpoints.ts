import { apiRequest } from '../auth_store'
import type { components, OperationKey, operations } from './api_types'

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
export type FileRecord = components['schemas']['File']
export type ConversationList = operations['GET /conversations']['response']
export type MessageList = operations['GET /conversations/{id}/messages']['response']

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
  stopMessage: (conversationId: string, messageId: string) =>
    apiRequest<void>(`/v1/conversations/${encodeURIComponent(conversationId)}/stop`, {
      method: 'POST',
      body: JSON.stringify({ message_id: messageId }),
    }),
}

export const settingsApi = {
  get: () => call<'GET /settings'>('GET /settings', '/v1/settings'),
  patch: (body: operations['PATCH /settings']['body'], version?: number) =>
    call<'PATCH /settings'>('PATCH /settings', '/v1/settings', {
      body,
      headers: version === undefined ? {} : { 'If-Match': String(version) },
    }),
  reset: () => call<'POST /settings/reset'>('POST /settings/reset', '/v1/settings/reset'),
  usageSummary: () =>
    call<'GET /usage/summary'>('GET /usage/summary', '/v1/usage/summary?range=month'),
  unreadCount: () =>
    call<'GET /notifications/unread-count'>(
      'GET /notifications/unread-count',
      '/v1/notifications/unread-count',
    ),
}
