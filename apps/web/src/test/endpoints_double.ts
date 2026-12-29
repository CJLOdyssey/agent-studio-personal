// 全部 api/endpoints 模块替身（单例）。
//
// 多个测试文件各自 `vi.mock('.../api/endpoints', () => ({ ... }))` 时，关闭隔离运行会让同一
// 模块被注册两次：后注册的替身替换模块，已加载组件仍持有旧替身，测试里的
// `mockResolvedValue` 全写进组件不读的那份，表现为整文件失败。因此全仓统一从这里取同一批
// `vi.fn`：各测试用 `vi.mock(spec, async () => { const { endpointsMock } = await import(...); return endpointsMock })`。
//
// 这里只放“可设置的空替身 + 中性默认值”，具体返回值由各测试在 beforeEach/用例里设置。
import { vi, type Mock } from 'vitest'

type ApiGroup = Record<string, Mock>

// 显式键类型：既保证键存在（不退化 undefined），也避免推断类型引用 vitest 内部 Procedure（TS2883）。
type AuthApiKeys =
  | 'sendCode'
  | 'loginWithPassword'
  | 'codeLogin'
  | 'register'
  | 'verifyPasswordResetCode'
  | 'confirmPasswordReset'
  | 'sendMeCode'
  | 'requestAccountDeletion'
  | 'cancelAccountDeletion'
type ChatApiKeys =
  | 'getConversation'
  | 'renameConversation'
  | 'deleteConversation'
  | 'getCitationDetail'
  | 'listConversations'
type TodosApiKeys = 'create' | 'get' | 'update' | 'remove' | 'complete' | 'reopen' | 'list'

interface EndpointsDouble {
  authApi: Record<AuthApiKeys, Mock>
  agentsApi: Record<'list' | 'get' | 'create' | 'update' | 'remove' | 'upgradePrompt', Mock>
  artifactsApi: Record<'list', Mock>
  auditApi: Record<'list' | 'exportCsv', Mock>
  chatApi: Record<ChatApiKeys, Mock>
  dataRightsApi: Record<
    | 'listMemories'
    | 'createMemory'
    | 'deleteMemory'
    | 'createExport'
    | 'uploadBackup'
    | 'createImport'
    | 'clearBusiness'
    | 'getJob',
    Mock
  >
  filesApi: Record<'uploadKbDocument' | 'uploadProjectFile', Mock>
  jobsApi: Record<'get', Mock>
  kbApi: Record<
    | 'list'
    | 'get'
    | 'create'
    | 'update'
    | 'remove'
    | 'reindex'
    | 'listFolders'
    | 'createFolder'
    | 'updateFolder'
    | 'bulkImport'
    | 'createBlankDocument'
    | 'listDocFolders'
    | 'createDocFolder'
    | 'updateDocFolder'
    | 'deleteDocFolder'
    | 'deleteFolder'
    | 'getSearchConfig'
    | 'updateSearchConfig'
    | 'searchTest'
    | 'downloadQaTemplate'
    | 'listWebsites'
    | 'syncWebsites'
    | 'listDocuments'
    | 'createDocument'
    | 'createImageDataset'
    | 'exportKnowledgeBase'
    | 'getDocument'
    | 'retryDocument'
    | 'documentErrorReport'
    | 'updateDocument'
    | 'deleteDocument'
    | 'listChunks'
    | 'insertChunk'
    | 'updateChunk'
    | 'deleteChunk'
    | 'testHistory'
    | 'listAgents',
    Mock
  >
  modelsApi: Record<
    | 'listProviders'
    | 'listModels'
    | 'createProvider'
    | 'updateProvider'
    | 'deleteProvider'
    | 'updateCredential'
    | 'verifyProvider'
    | 'remoteModels'
    | 'createModel'
    | 'updateModel'
    | 'deleteModel'
    | 'testModel',
    Mock
  >
  notificationsApi: Record<'list', Mock>
  projectsApi: Record<
    | 'list'
    | 'get'
    | 'update'
    | 'archive'
    | 'restore'
    | 'remove'
    | 'conversations'
    | 'files'
    | 'addFile'
    | 'removeFile'
    | 'memories'
    | 'addMemory'
    | 'removeMemory'
    | 'setKbs',
    Mock
  >
  resourcesApi: Record<
    | 'list'
    | 'get'
    | 'create'
    | 'update'
    | 'remove'
    | 'references'
    | 'listVersions'
    | 'getVersion'
    | 'bulk'
    | 'test'
    | 'testTool'
    | 'refreshMcpTools'
    | 'startMcpOAuth',
    Mock
  >
  settingsApi: Record<
    'get' | 'patch' | 'reset' | 'usageSummary' | 'unreadCount' | 'cleanupPreview' | 'cleanupNow',
    Mock
  >
  todosApi: Record<TodosApiKeys, Mock>
  usageApi: Record<'events' | 'exportCsv', Mock>
  newIdempotencyKey: Mock
  waitForDataJob: Mock
}

// 用字面量联合键返回 Record<K, Mock>：键精确存在，避免索引签名在
// noUncheckedIndexedAccess 下退化成 Mock | undefined。
const group = <K extends string>(methods: readonly K[]): Record<K, Mock> =>
  Object.fromEntries(methods.map((method) => [method, vi.fn()])) as Record<K, Mock>

// 默认实现集中在一处，复位时一并恢复，避免关隔离运行下上一个文件的 mockResolvedValue 残留。
const applyDefaults = () => {
  endpointsMock.chatApi.listConversations.mockResolvedValue({ items: [], next_cursor: null })
  endpointsMock.todosApi.list.mockResolvedValue({ items: [], next_cursor: null })
  endpointsMock.newIdempotencyKey.mockReturnValue('idem-key')
}

/** 把全部替身恢复成“无调用记录、无自定义实现、带中性默认值”的状态。 */
export const resetEndpointsMock = () => {
  for (const value of Object.values(endpointsMock) as unknown[]) {
    if (typeof value === 'function') {
      ;(value as Mock).mockReset()
      continue
    }
    for (const fn of Object.values(value as ApiGroup)) fn.mockReset()
  }
  applyDefaults()
}

export const endpointsMock: EndpointsDouble = {
  authApi: group([
    'sendCode',
    'loginWithPassword',
    'codeLogin',
    'register',
    'verifyPasswordResetCode',
    'confirmPasswordReset',
    'sendMeCode',
    'requestAccountDeletion',
    'cancelAccountDeletion',
  ]),
  agentsApi: group(['list', 'get', 'create', 'update', 'remove', 'upgradePrompt']),
  artifactsApi: group(['list']),
  auditApi: group(['list', 'exportCsv']),
  chatApi: {
    ...group(['getConversation', 'renameConversation', 'deleteConversation', 'getCitationDetail']),
    // 外壳与首页会立即拉会话/待办列表，默认给空列表避免未设置时渲染崩。
    listConversations: vi.fn().mockResolvedValue({ items: [], next_cursor: null }),
  },
  dataRightsApi: group([
    'listMemories',
    'createMemory',
    'deleteMemory',
    'createExport',
    'uploadBackup',
    'createImport',
    'clearBusiness',
    'getJob',
  ]),
  filesApi: group(['uploadKbDocument', 'uploadProjectFile']),
  jobsApi: group(['get']),
  kbApi: group([
    'list',
    'get',
    'create',
    'update',
    'remove',
    'reindex',
    'listFolders',
    'createFolder',
    'updateFolder',
    'bulkImport',
    'createBlankDocument',
    'listDocFolders',
    'createDocFolder',
    'updateDocFolder',
    'deleteDocFolder',
    'deleteFolder',
    'getSearchConfig',
    'updateSearchConfig',
    'searchTest',
    'downloadQaTemplate',
    'listWebsites',
    'syncWebsites',
    'listDocuments',
    'createDocument',
    'createImageDataset',
    'exportKnowledgeBase',
    'getDocument',
    'retryDocument',
    'documentErrorReport',
    'updateDocument',
    'deleteDocument',
    'listChunks',
    'insertChunk',
    'updateChunk',
    'deleteChunk',
    'testHistory',
    'listAgents',
  ]),
  modelsApi: group([
    'listProviders',
    'listModels',
    'createProvider',
    'updateProvider',
    'deleteProvider',
    'updateCredential',
    'verifyProvider',
    'remoteModels',
    'createModel',
    'updateModel',
    'deleteModel',
    'testModel',
  ]),
  notificationsApi: group(['list']),
  projectsApi: group([
    'list',
    'get',
    'update',
    'archive',
    'restore',
    'remove',
    'conversations',
    'files',
    'addFile',
    'removeFile',
    'memories',
    'addMemory',
    'removeMemory',
    'setKbs',
  ]),
  resourcesApi: group([
    'list',
    'get',
    'create',
    'update',
    'remove',
    'references',
    'listVersions',
    'getVersion',
    'bulk',
    'test',
    'testTool',
    'refreshMcpTools',
    'startMcpOAuth',
  ]),
  settingsApi: group([
    'get',
    'patch',
    'reset',
    'usageSummary',
    'unreadCount',
    'cleanupPreview',
    'cleanupNow',
  ]),
  todosApi: {
    ...group(['create', 'get', 'update', 'remove', 'complete', 'reopen']),
    list: vi.fn().mockResolvedValue({ items: [], next_cursor: null }),
  },
  usageApi: group(['events', 'exportCsv']),
  // 幂等键在断言里以固定值出现（pending_deletion 断言 'idem-key'），保持固定字符串。
  newIdempotencyKey: vi.fn(),
  waitForDataJob: vi.fn(),
}

applyDefaults()
